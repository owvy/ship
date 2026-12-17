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

import type { StepContext, StepOption, StepValue } from '../config/config.js';

import { isRecord } from '../lib/json.js';
import { plural } from '../lib/text.js';
import { type AppliedMigration, historyProblem, type LocalMigration, urlProblem } from './prisma-history.js';

/** Where the database is and what may migrate it. */
export interface PrismaOptions {
	/** Where the migrations are, from the repository root. Default: `prisma/migrations`. */
	readonly migrations?: string;
	/** Roles that must never run migrations, such as the app's own, which can't change tables. */
	readonly notUsers?: readonly string[];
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

/** What ship uses of `pg`: a client that connects, runs one query and ends. */
interface PgClient {
	readonly connect: () => Promise<unknown>;
	readonly end: () => Promise<unknown>;
	readonly query: (sql: string) => Promise<{ readonly rows: readonly AppliedMigration[] }>;
}

interface PgModule {
	readonly Client: new (options: { readonly connectionString: string }) => PgClient;
}

const isPgModule = (value: unknown): value is PgModule => isRecord(value) && typeof value['Client'] === 'function';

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

/** Postgres's code for a missing table: no `_prisma_migrations` yet, so nothing was applied. */
const undefinedTable = '42P01';

/** The database's `_prisma_migrations` rows. Only reads. */
async function readApplied(rootDirectory: string, url: string): Promise<readonly AppliedMigration[]> {
	const client = new (appPg(rootDirectory).Client)({ connectionString: url });
	await client.connect();
	try {
		const { rows } = await client.query(
			`SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack" FROM _prisma_migrations`,
		);
		return rows;
	} catch (error) {
		if (isRecord(error) && error['code'] === undefinedTable) {
			return [];
		}

		throw error;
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

/** The repo's migrations, each with its `migration.sql`. */
async function readLocal(folder: string): Promise<LocalMigration[]> {
	const entries = await readFolder(folder);
	return Promise.all(
		entries
			.filter((entry) => entry.isDirectory())
			.map(async ({ name }) => ({ name, sql: await readFile(path.join(folder, name, 'migration.sql'), 'utf8') })),
	);
}

interface Settings {
	readonly folder: string;
	readonly notUsers: readonly string[];
}

/** Stops with the reason the database can't take `prisma migrate deploy` now; says how far behind it is otherwise. */
async function checkDatabase(step: StepContext, settings: Settings): Promise<string> {
	const url = step.env['DATABASE_URL'] ?? '';
	const problem = urlProblem(url, settings.notUsers);
	if (problem !== null) {
		throw new Error(`Stopped before migrating: ${problem}`);
	}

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
 *     const database = prismaMigrations({ url: keys.DATABASE_URL_UNPOOLED, notUsers: ['app_user'] });
 *     beforeDeploy: [database.check, 'npm test'],
 *     deploy: [database.migrate, 'vercel deploy --prod'],
 */
export function prismaMigrations(options: PrismaOptions): PrismaSteps {
	const settings = { folder: options.migrations ?? 'prisma/migrations', notUsers: options.notUsers ?? [] };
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
			env,
			name: `prisma: check again, then ${migrateCommand}`,
			run: async (step: StepContext) => {
				const url = await checkDatabase(step, settings);
				const code = await step.runCommand(migrateCommand, { DATABASE_URL: url });
				if (code !== 0) {
					throw new Error(`\`${migrateCommand}\` failed (exit code ${code}).`);
				}
			},
		},
	};
}
