// Whether a database can take `prisma migrate deploy` as it is: its
// `_prisma_migrations` rows against the repo's migrations folder, and the
// URL a migration runs with. Kept free of I/O so it can be tested.

import { createHash } from 'node:crypto';

/** A row of `_prisma_migrations`: what Prisma recorded when it applied a migration. */
export interface AppliedMigration {
	/** Prisma's SHA-256 of the migration's SQL when it was applied. */
	readonly checksum: string;
	/** Whether it ran to the end; false for one that failed halfway. */
	readonly finished: boolean;
	readonly name: string;
	/** Whether `prisma migrate resolve --rolled-back` marked it, so it no longer counts. */
	readonly rolledBack: boolean;
}

/** A migration in the repo: its folder name and its `migration.sql`. */
export interface LocalMigration {
	readonly name: string;
	readonly sql: string;
}

const hex = (bytes: Buffer, width: number): string =>
	[...bytes].map((byte) => byte.toString(16).padStart(width, '0')).join('');

/**
 * Whether `sql` is what Prisma recorded as `checksum`, as Prisma itself
 * decides: the SHA-256 of the SQL with its line endings as they are, as LF or
 * as CRLF (a checkout with Windows line endings), written in hex with or
 * without each byte's leading zero (Prisma 2.7 to 2.12 left it out).
 */
export function matchesChecksum(sql: string, checksum: string): boolean {
	return [sql, sql.replaceAll('\r\n', '\n'), sql.replaceAll(/\r?\n/gu, () => '\r\n')].some((text) => {
		const digest = createHash('sha256').update(text).digest();
		return checksum === hex(digest, 2) || checksum === hex(digest, 1);
	});
}

/**
 * Why the applied migrations don't match the repo, or null when
 * `prisma migrate deploy` can run: migrations not applied yet are fine; one
 * the repo doesn't have, one that failed halfway, or one whose SQL changed
 * since it was applied stops the deploy before anything changes.
 */
export function historyProblem(applied: readonly AppliedMigration[], local: readonly LocalMigration[]): string | null {
	const scripts = new Map(local.map(({ name, sql }) => [name, sql]));
	for (const migration of applied) {
		if (migration.rolledBack) {
			continue;
		}

		const sql = scripts.get(migration.name);
		if (sql === undefined) {
			return `it has ${migration.name}, which the repo doesn't`;
		}

		if (!migration.finished) {
			return `${migration.name} failed on it`;
		}

		if (!matchesChecksum(sql, migration.checksum)) {
			return `${migration.name} changed since it was applied`;
		}
	}

	return null;
}

/** Hosts known to be connection poolers, which can't hold Prisma's migration lock. */
const poolers: readonly { readonly host: RegExp; readonly name: string; readonly port?: string }[] = [
	{ host: /^[^.]+-pooler\./u, name: 'Neon' },
	{ host: /\.pooler\.supabase\.com$/u, name: 'Supabase' },
	{ host: /^/u, name: 'Supabase', port: '6543' },
];

function parseUrl(url: string): null | URL {
	try {
		return new URL(url);
	} catch {
		return null;
	}
}

/**
 * Why `url` can't run migrations, or null when it can: it must be a
 * Postgres URL on a direct host, since a pooler can't hold Prisma's
 * migration lock, and not one of the users in `notUsers`, such as the app's
 * own role that can't change tables. Never says the URL itself.
 */
export function urlProblem(url: string, notUsers: readonly string[]): string | null {
	if (url === '') {
		return "the migration URL is empty. Give prismaMigrations({ url }) the owner's URL, such as keys.DATABASE_URL_UNPOOLED.";
	}

	const parsed = parseUrl(url);
	if (parsed === null) {
		return "the migration URL isn't a valid URL.";
	}

	if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
		return "the migration URL isn't a postgresql:// URL.";
	}

	const pooler = poolers.find(
		({ host, port }) => host.test(parsed.hostname) && (port === undefined || parsed.port === port),
	);
	if (pooler !== undefined) {
		return `the migration URL is ${pooler.name}'s pooled connection, which can't hold Prisma's migration lock. Use the direct one.`;
	}

	const user = decodeURIComponent(parsed.username);
	return notUsers.includes(user)
		? `the migration URL connects as ${user}, which this app keeps from changing tables. Use the owner's URL.`
		: null;
}
