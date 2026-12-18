// Prisma Migrate: two deploy steps for an app on Prisma Migrate and
// Postgres, as code steps (ship's core knows nothing of Prisma). `check`, in
// `beforeDeploy`, stops before anything changes when the database can't
// take `prisma migrate deploy` as it is; `migrate`, in `deploy`, checks
// again, then runs it. Both read the owner's URL from `url`, never printed,
// and the database with the app's own `pg` package.

import type { Dirent } from 'node:fs';

import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { StepContext, StepOption, StepValue } from '../config/environments.js';

import { isRecord } from '../lib/json.js';
import { errorText, plural } from '../lib/text.js';
import {
	type AppliedMigration,
	historyProblem,
	historyTable,
	type LocalMigration,
	pgUrl,
	urlProblem,
} from './prisma-history.js';

/** Where the database is and what may migrate it. */
export interface PrismaOptions {
	/** Where the migrations are, from the repository root. Default: `prisma/migrations`. */
	readonly migrations?: string;
	/** Database users that must never run migrations, such as the app's own, which can't change tables. */
	readonly refuseUsers?: readonly string[];
	/**
	 * The owner's direct URL, read before anything changes and never printed:
	 * one of the environment's keys, such as `keys.DATABASE_URL_UNPOOLED`, or
	 * a secret reference.
	 */
	readonly url: StepValue;
}

/** The two steps, for `beforeDeploy` and `deploy`. */
export interface PrismaSteps {
	/** Stops before anything changes when the database can't take `prisma migrate deploy` as it is. */
	readonly check: StepOption;
	/** Checks again, then runs `prisma migrate deploy` with `DATABASE_URL` set to the URL. */
	readonly migrate: StepOption;
}

/** What ship uses of `pg`: a client that connects, runs queries and ends. */
interface PgClient {
	readonly connect: () => Promise<unknown>;
	readonly end: () => Promise<unknown>;
	readonly query: (sql: string, values?: readonly string[]) => Promise<{ readonly rows: readonly unknown[] }>;
}

interface PgModule {
	readonly Client: new (options: {
		readonly connectionString: string;
		readonly connectionTimeoutMillis: number;
		readonly query_timeout: number;
	}) => PgClient;
}

const isPgModule = (value: unknown): value is PgModule => isRecord(value) && typeof value['Client'] === 'function';

/** How long connecting, and each query, may take: a database that doesn't answer stops the step. */
const databaseTimeout = 15_000;

/** The app's own `pg`, so ship adds no database driver of its own. */
function appPg(rootDirectory: string): PgModule {
	try {
		const loaded: unknown = createRequire(path.join(rootDirectory, 'package.json'))('pg');
		if (isPgModule(loaded)) {
			return loaded;
		}
	} catch {
		// Not installed: said below.
	}

	throw new Error(
		"The Prisma steps read the database with your app's `pg` package, which isn't installed. Add it: npm install --save-dev pg",
	);
}

/** Stops unless the app has the Prisma CLI, which `migrate` runs: better known before anything changes. */
function needPrismaCli(rootDirectory: string): void {
	try {
		createRequire(path.join(rootDirectory, 'package.json')).resolve('prisma/package.json');
	} catch {
		throw new Error("The `prisma` package isn't installed in this app. Add it: npm install --save-dev prisma");
	}
}

const isApplied = (row: unknown): row is AppliedMigration =>
	isRecord(row) &&
	typeof row['name'] === 'string' &&
	typeof row['checksum'] === 'string' &&
	typeof row['finished'] === 'boolean' &&
	typeof row['rolledBack'] === 'boolean';

/**
 * The history's rows, read with `client`. Without the table, a schema with
 * no tables is a new database, and nothing was applied; one with tables
 * isn't the database Prisma migrated, or not its schema.
 */
async function readHistory(client: PgClient, url: string): Promise<readonly AppliedMigration[]> {
	const { schema, table } = historyTable(url);
	const found = await client.query(
		'SELECT to_regclass($1) IS NOT NULL AS history, EXISTS (SELECT FROM information_schema.tables WHERE table_schema = $2) AS tables',
		[table, schema],
	);
	const [state] = found.rows;
	if (!isRecord(state) || state['history'] !== true) {
		if (isRecord(state) && state['tables'] === false) {
			return [];
		}

		throw new Error(
			`the schema "${schema}" has tables but no _prisma_migrations, so Prisma never migrated it. Is it the right database, and the right schema (the URL's schema parameter, or public)?`,
		);
	}

	const { rows } = await client.query(
		`SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack" FROM ${table}`,
	);
	const applied = rows.filter((row) => isApplied(row));
	if (applied.length !== rows.length) {
		throw new Error(`${table} holds rows that aren't Prisma's`);
	}

	return applied;
}

/** The database's `_prisma_migrations` rows. Only reads. */
async function readApplied(rootDirectory: string, url: string): Promise<readonly AppliedMigration[]> {
	const client = new (appPg(rootDirectory).Client)({
		connectionString: pgUrl(url),
		connectionTimeoutMillis: databaseTimeout,
		query_timeout: databaseTimeout,
	});
	try {
		await client.connect();
		return await readHistory(client, url);
	} catch (error) {
		throw new Error(`Stopped before migrating: couldn't read the database's migration history: ${errorText(error)}`, {
			cause: error,
		});
	} finally {
		await client.end();
	}
}

async function readFolder(folder: string): Promise<Dirent[]> {
	try {
		return await readdir(folder, { withFileTypes: true });
	} catch {
		throw new Error(`There is no migrations folder at ${folder}. Set prismaMigrations({ migrations }) to it.`);
	}
}

/** A migration's `migration.sql`, each byte as one character (see `LocalMigration`). */
async function readSql(folder: string, name: string): Promise<string> {
	try {
		return await readFile(path.join(folder, name, 'migration.sql'), 'latin1');
	} catch {
		throw new Error(`The migration ${name} has no migration.sql in ${folder}.`);
	}
}

/** The repo's migrations, each with its `migration.sql`. */
async function readLocal(folder: string): Promise<LocalMigration[]> {
	const entries = await readFolder(folder);
	return Promise.all(
		entries
			.filter((entry) => entry.isDirectory())
			.map(async ({ name }) => ({ name, sql: await readSql(folder, name) })),
	);
}

interface Settings {
	readonly folder: string;
	readonly refuseUsers: readonly string[] | undefined;
}

/** Stops with the reason the database can't take `prisma migrate deploy` now; says how far behind it is otherwise. */
async function checkDatabase(step: StepContext, settings: Settings): Promise<string> {
	const url = step.env['DATABASE_URL'] ?? '';
	const problem = urlProblem(url, settings.refuseUsers);
	if (problem !== null) {
		throw new Error(`Stopped before migrating: ${problem}`);
	}

	needPrismaCli(step.rootDirectory);
	const local = await readLocal(path.resolve(step.rootDirectory, settings.folder));
	const applied = await step.waitFor("Reading the database's migration history", async () =>
		readApplied(step.rootDirectory, url),
	);
	const mismatch = historyProblem(applied, local);
	if (mismatch !== null) {
		throw new Error(
			`Stopped before migrating: the database's migration history doesn't match the repo: ${mismatch}. Nothing was changed; fix the database by hand.`,
		);
	}

	const done = new Set(applied.filter(({ rolledBack }) => !rolledBack).map(({ name }) => name));
	const waiting = local.filter(({ name }) => !done.has(name)).length;
	step.print(
		`The database's migration history matches the repo: ${plural(done.size, 'migration', 'migrations')} applied, ${waiting} to apply.`,
	);
	return url;
}

const migrateCommand = 'npx --no-install prisma migrate deploy';

/**
 * The Prisma Migrate steps for one database URL, the same for every
 * environment: each reads its own value of `url` when it is a key.
 *
 *     const database = prismaMigrations({ url: keys.DATABASE_URL_UNPOOLED, refuseUsers: ['app_user'] });
 *     beforeDeploy: [database.check, 'npm test'],
 *     deploy: [database.migrate, 'vercel deploy --prod'],
 */
export function prismaMigrations(options: PrismaOptions): PrismaSteps {
	const settings = { folder: options.migrations ?? 'prisma/migrations', refuseUsers: options.refuseUsers };
	const env = { DATABASE_URL: options.url };
	return {
		check: {
			env,
			name: "prisma: check the database's migration history",
			run: async (step: StepContext) => {
				await checkDatabase(step, settings);
			},
		},
		migrate: {
			commands: [migrateCommand],
			env,
			name: `prisma: check again, then ${migrateCommand}`,
			run: async (step: StepContext) => {
				const url = await checkDatabase(step, settings);
				return step.runCommand(migrateCommand, { DATABASE_URL: url });
			},
		},
	};
}
