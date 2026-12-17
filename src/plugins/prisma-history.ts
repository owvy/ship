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

/** A migration in the repo: its folder name and the bytes of its `migration.sql`. */
export interface LocalMigration {
	readonly name: string;
	/** The file read as `latin1`, one character for each byte, so no byte is changed on the way to its checksum. */
	readonly sql: string;
}

const hex = (bytes: Buffer, width: number): string =>
	[...bytes].map((byte) => byte.toString(16).padStart(width, '0')).join('');

/**
 * Whether `sql` (a file's bytes, read as `latin1`) is what Prisma recorded as
 * `checksum`, as Prisma itself decides: the SHA-256 of the SQL with its line
 * endings as they are, as LF or
 * as CRLF (a checkout with Windows line endings), written in hex with or
 * without each byte's leading zero (Prisma 2.7 to 2.12 left it out).
 */
export function matchesChecksum(sql: string, checksum: string): boolean {
	return [sql, sql.replaceAll('\r\n', '\n'), sql.replaceAll(/\r?\n/gu, () => '\r\n')].some((text) => {
		const digest = createHash('sha256').update(text, 'latin1').digest();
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

/**
 * The transaction poolers ship knows for sure, which can't hold Prisma's
 * migration lock. A session pooler can, so Supabase's on port 5432 passes.
 */
function poolerOf(url: URL): null | string {
	if (/^[^.]+-pooler\./u.test(url.hostname)) {
		return "Neon's pooled connection";
	}

	if (/\.supabase\.com?$/u.test(url.hostname) && url.port === '6543') {
		return "Supabase's transaction pooler";
	}

	return url.searchParams.get('pgbouncer') === 'true' ? 'marked pgbouncer=true' : null;
}

/** `url` parsed, with the user it connects as; null when it isn't a URL. */
function parseUrl(url: string): null | { readonly parsed: URL; readonly user: string } {
	try {
		const parsed = new URL(url);
		return { parsed, user: parsed.searchParams.get('user') ?? decodeURIComponent(parsed.username) };
	} catch {
		return null;
	}
}

/**
 * Why `url` can't run migrations, or null when it can: it must be a
 * Postgres URL, not a transaction pooler, and not one of `refuseUsers`, such
 * as the app's own role that can't change tables. Never says the URL itself.
 */
export function urlProblem(url: string, refuseUsers?: readonly string[]): string | null {
	if (url === '') {
		return "the migration URL is empty. Give prismaMigrations({ url }) the owner's URL, such as keys.DATABASE_URL_UNPOOLED.";
	}

	const read = parseUrl(url);
	if (read === null) {
		return "the migration URL isn't a valid URL.";
	}

	if (!['postgres:', 'postgresql:'].includes(read.parsed.protocol)) {
		return "the migration URL isn't a postgresql:// URL.";
	}

	const pooler = poolerOf(read.parsed);
	if (pooler !== null) {
		return `the migration URL is ${pooler}, which can't hold Prisma's migration lock. Use the direct one.`;
	}

	return refuseUsers?.includes(read.user) === true
		? `the migration URL connects as ${read.user}, which this app keeps from changing tables. Use the owner's URL.`
		: null;
}

/** A name as Postgres reads it in SQL, whatever is in it. */
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** Where Prisma keeps its history for `url`: the schema of its `schema` parameter (`public` without one), and the table in SQL. */
export function historyTable(url: string): { readonly schema: string; readonly table: string } {
	const schema = new URL(url).searchParams.get('schema') ?? 'public';
	return { schema, table: `${quoted(schema)}.${quoted('_prisma_migrations')}` };
}

/**
 * `url` for the `pg` package. It reads the `sslmode`s `prefer`, `require`
 * and `verify-ca` as `verify-full`, and warns that its next major version
 * won't. Saying `verify-full` keeps the certificate checked whatever the
 * `pg` version, and the warning out of the deploy.
 */
export const pgUrl = (url: string): string =>
	url.replace(/(?<=[&?]sslmode=)(?:prefer|require|verify-ca)(?=&|$)/u, 'verify-full');
