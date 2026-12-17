// `prisma check|migrate`: deploy steps for an app on Prisma Migrate and
// Postgres. `check` stops before anything changes when the database can't
// take `prisma migrate deploy` as it is; `migrate` checks again, then runs
// it. Both read the URL from DATABASE_URL, which a step sets from a key,
// such as { DATABASE_URL: keys.DATABASE_URL_UNPOOLED }; it is never printed.
// The database is read with the app's own `pg` package.

import type { Dirent } from 'node:fs';

import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { Context } from '../cli/context.js';

import { parseArguments } from '../cli/arguments.js';
import { CommandError } from '../lib/errors.js';
import { isRecord } from '../lib/json.js';
import { plural } from '../lib/text.js';
import { type AppliedMigration, historyProblem, type LocalMigration, urlProblem } from './history.js';

const usage = 'Usage: owvy-ship prisma check|migrate [--migrations <folder>] [--not-user <name,...>]';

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

	throw new CommandError(
		"`owvy-ship prisma` reads the database with your app's `pg` package, which isn't installed. Add it: npm install --save-dev pg",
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
		throw new CommandError(`There is no migrations folder at ${folder}. Point to it with --migrations <folder>.`);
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

/** Stops with the reason the database can't take `prisma migrate deploy` now; says how far behind it is otherwise. */
async function checkDatabase(
	context: Context,
	options: { readonly folder: string; readonly notUsers: readonly string[] },
): Promise<void> {
	const url = context.plugins.env['DATABASE_URL'] ?? '';
	const problem = urlProblem(url, options.notUsers);
	if (problem !== null) {
		throw new CommandError(`Stopped before migrating: ${problem}`);
	}

	const local = await readLocal(options.folder);
	const applied = await context.waitFor("Reading the database's migration history", async () =>
		readApplied(context.rootDirectory, url),
	);
	const mismatch = historyProblem(applied, local);
	if (mismatch !== null) {
		throw new CommandError(
			`Stopped before migrating: the database's migration history doesn't match the repo: ${mismatch}. Nothing was changed; fix the database by hand.`,
		);
	}

	const done = new Set(applied.filter(({ rolledBack }) => !rolledBack).map(({ name }) => name));
	const waiting = local.filter(({ name }) => !done.has(name)).length;
	context.print(
		`The database's migration history matches the repo: ${plural(done.size, 'migration', 'migrations')} applied, ${waiting} to apply.`,
	);
}

/** `prisma check|migrate`: see the top of this file. */
export async function prisma(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { positional, values } = parseArguments(commandArguments, { values: ['--migrations', '--not-user'] });
	const [task, ...extra] = positional;
	if ((task !== 'check' && task !== 'migrate') || extra.length > 0) {
		throw new CommandError(usage);
	}

	const notUsers = (values.get('--not-user') ?? '')
		.split(',')
		.map((user) => user.trim())
		.filter((user) => user !== '');
	const folder = path.resolve(context.rootDirectory, values.get('--migrations') ?? 'prisma/migrations');
	await checkDatabase(context, { folder, notUsers });
	if (task === 'check') {
		return;
	}

	const command = 'npx --no-install prisma migrate deploy';
	const code = await context.runCommand(command);
	if (code !== 0) {
		throw new CommandError(`\`${command}\` failed (exit code ${code}).`);
	}
}
