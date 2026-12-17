import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import type { StepOption } from '../config/config.js';

import { useTestRepo } from '../test/repo.js';
import { prismaMigrations, type PrismaOptions } from './prisma.js';

const repo = useTestRepo();

const ownerUrl = 'postgresql://owner:secret@ep-cool-1.eu.aws.neon.tech/db';

/**
 * A stand-in for the app's `pg`. Its database is fake-db.json: the history's
 * rows, null for a new database, { "tables": true } for one with tables but
 * no history, or { "error": ... } for a query that fails. Each call goes on
 * fake-db.log, so tests see what was asked and the connection end.
 */
const fakePg = `
const { appendFileSync, readFileSync } = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const log = (line) => appendFileSync(path.join(root, 'fake-db.log'), line + '\\n');
class Client {
	constructor(options) { this.options = options; }
	async connect() {
		log('connect ' + JSON.stringify(this.options));
		if (this.options.connectionString.includes('down')) throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
	}
	async query(sql, values = []) {
		log('query ' + sql + ' ' + JSON.stringify(values));
		const database = JSON.parse(readFileSync(path.join(root, 'fake-db.json'), 'utf8'));
		const failure = Array.isArray(database) ? undefined : database?.error;
		if (failure !== undefined) { throw typeof failure === 'string' ? failure : Object.assign(new Error(failure.message), failure); }
		if (sql.startsWith('SELECT to_regclass($1)')) {
			return { rows: [{ history: Array.isArray(database), tables: database !== null }] };
		}
		if (!/^SELECT .+ FROM "(?:[^"]|"")+"\\."_prisma_migrations"$/.test(sql)) { throw new Error('syntax error'); }
		return { rows: database };
	}
	async end() { log('end'); }
}
module.exports = { Client };
`;

/** The repo's migrations, and a database holding `table` (see fakePg). */
function setUp(table: unknown, folder = 'prisma/migrations'): void {
	repo.write(`${folder}/1_init/migration.sql`, 'CREATE TABLE a ();\n');
	repo.write(`${folder}/2_pets/migration.sql`, 'CREATE TABLE b ();\n');
	repo.write(`${folder}/migration_lock.toml`, 'provider = "postgresql"\n');
	repo.write('node_modules/pg/package.json', '{ "name": "pg", "main": "index.js" }\n');
	repo.write('node_modules/pg/index.js', fakePg);
	repo.write('node_modules/prisma/package.json', '{ "name": "prisma" }\n');
	repo.write('fake-db.json', JSON.stringify(table));
	rmSync(path.join(repo.root(), 'fake-db.log'), { force: true });
}

/** What the fake database was asked, in order, in full. */
const asked = (): string[] => readFileSync(path.join(repo.root(), 'fake-db.log'), 'utf8').trim().split('\n');

/** What the fake database was asked, in order, by the first word of each call. */
const calls = (): string[] => asked().map((line) => line.split(' ', 1).join(''));

/** Prisma's checksum of a migration.sql. */
const sha = async (text: string): Promise<string> =>
	(await import('node:crypto')).createHash('sha256').update(text).digest('hex');

/** What one run of a step did: its output, waits, commands and what it threw. */
interface Ran {
	/** What the error it threw came from, when it says. */
	readonly cause?: unknown;
	readonly commands: (readonly [string, Readonly<Record<string, string>> | undefined])[];
	readonly error: string | null;
	/** What the step resolved to: the exit code of its command, or null for nothing. */
	readonly exitCode: null | number;
	readonly output: string[];
	readonly waits: string[];
}

/**
 * Runs `which` of the plugin's steps as ship would, with DATABASE_URL set to
 * `url` (none when null) and the migrate command ending with `exitCode`.
 */
async function runStep(
	which: 'check' | 'migrate',
	options: Partial<Omit<PrismaOptions, 'url'>> & { readonly exitCode?: number; readonly url?: null | string } = {},
): Promise<Ran> {
	const { exitCode = 0, url = ownerUrl, ...plugin } = options;
	const step: StepOption = prismaMigrations({ url: 'unused', ...plugin })[which];
	if (typeof step === 'string' || typeof step.run === 'string') {
		throw new TypeError('expected a code step');
	}

	const ran: Ran = { commands: [], error: null, exitCode: null, output: [], waits: [] };
	try {
		const ended = await step.run({
			env: url === null ? {} : { DATABASE_URL: url },
			print: (text) => {
				ran.output.push(text);
			},
			rootDirectory: repo.root(),
			runCommand: async (command, env) => {
				ran.commands.push([command, env]);
				return exitCode;
			},
			waitFor: async (label, work) => {
				ran.waits.push(label);
				return work();
			},
		});
		return { ...ran, exitCode: ended ?? null };
	} catch (error) {
		return error instanceof Error
			? { ...ran, cause: error.cause, error: error.message }
			: { ...ran, error: String(error) };
	}
}

describe('prismaMigrations', () => {
	it('gives two code steps that read the URL it is given', () => {
		const { check, migrate } = prismaMigrations({ url: 'op://Acme/Live/DATABASE_URL_UNPOOLED' });
		for (const step of [check, migrate]) {
			expect(step).toMatchObject({ env: { DATABASE_URL: 'op://Acme/Live/DATABASE_URL_UNPOOLED' } });
		}

		expect(migrate).toMatchObject({ commands: ['npx --no-install prisma migrate deploy'] });
		expect(check).not.toHaveProperty('commands');

		expect([check, migrate].map((step) => (typeof step === 'string' ? step : Reflect.get(step, 'name')))).toStrictEqual(
			[
				"prisma: check the database's migration history",
				'prisma: check again, then npx --no-install prisma migrate deploy',
			],
		);
	});

	it('checks the history, then migrates with the same URL', async () => {
		setUp([
			{ checksum: 'old', finished: false, name: '9_tried', rolledBack: true },
			{ checksum: await sha('CREATE TABLE a ();\n'), finished: true, name: '1_init', rolledBack: false },
		]);
		const check = await runStep('check');
		expect(check).toStrictEqual({
			commands: [],
			error: null,
			exitCode: null,
			output: ["The database's migration history matches the repo: 1 migration applied, 1 to apply."],
			waits: ["Reading the database's migration history"],
		});
		expect(calls()).toStrictEqual(['connect', 'query', 'query', 'end']);

		const migrate = await runStep('migrate', { refuseUsers: ['app_user', 'other'] });
		expect([migrate.error, migrate.commands]).toStrictEqual([
			null,
			[['npx --no-install prisma migrate deploy', { DATABASE_URL: ownerUrl }]],
		]);
	});

	it('takes an empty database, another migrations folder and a URL with no user', async () => {
		setUp(null, 'db/migrations');
		const check = await runStep('check', {
			migrations: 'db/migrations',
			refuseUsers: ['app_user'],
			url: 'postgresql://ep-cool-1.eu.aws.neon.tech/db',
		});
		expect([check.error, ...check.output]).toStrictEqual([
			null,
			"The database's migration history matches the repo: 0 migrations applied, 2 to apply.",
		]);
	});

	it('stops before migrating, never printing the URL', async () => {
		setUp([{ checksum: 'changed', finished: true, name: '1_init', rolledBack: false }]);
		const cases: [Parameters<typeof runStep>[1], string][] = [
			[
				{},
				"Stopped before migrating: the database's migration history doesn't match the repo: 1_init changed since it was applied. Nothing was changed; fix the database by hand.",
			],
			[{ refuseUsers: ['app_user', 'owner'] }, 'Stopped before migrating: the migration URL connects as owner'],
			[{ url: '' }, 'Stopped before migrating: the migration URL is empty.'],
			[{ url: null }, 'Stopped before migrating: the migration URL is empty.'],
			[{ migrations: 'nowhere' }, 'There is no migrations folder at'],
			[
				{ url: 'postgresql://owner:secret@down.example/db' },
				"Stopped before migrating: couldn't read the database's migration history: connect ECONNREFUSED",
			],
		];
		for (const [options, message] of cases) {
			const ran = await runStep('migrate', options);
			expect(ran.error?.startsWith(message)).toBe(true);
			expect([ran.error, ...ran.output].join('')).not.toContain('secret');
			expect(ran.commands).toStrictEqual([]);
		}
	});

	it('stops on a failed query, a database Prisma never migrated or rows that are not its own, after closing the connection', async () => {
		const stopped = "Stopped before migrating: couldn't read the database's migration history: ";
		const cases: [unknown, string, string[]][] = [
			[
				{ error: { code: '42501', message: 'permission denied for table _prisma_migrations' } },
				'permission denied for table _prisma_migrations',
				['connect', 'query', 'end'],
			],
			[
				{ error: 'Connection terminated unexpectedly' },
				'Connection terminated unexpectedly',
				['connect', 'query', 'end'],
			],
			[
				{ tables: true },
				'the schema "public" has tables but no _prisma_migrations, so Prisma never migrated it. Is it the right database, and the right schema (the URL\'s schema parameter, or public)?',
				['connect', 'query', 'end'],
			],
			...[
				null,
				{ checksum: 1, finished: true, name: '1_init', rolledBack: false },
				{ checksum: 'a', finished: true, name: 1, rolledBack: false },
				{ checksum: 'a', finished: 't', name: '1_init', rolledBack: false },
				{ checksum: 'a', finished: true, name: '1_init', rolledBack: 0 },
			].map((row): [unknown, string, string[]] => [
				[row],
				'"public"."_prisma_migrations" holds rows that aren\'t Prisma\'s',
				['connect', 'query', 'query', 'end'],
			]),
		];
		for (const [database, message, expected] of cases) {
			setUp(database);
			const ran = await runStep('migrate');
			expect([ran.error, ran.commands]).toStrictEqual([stopped + message, []]);
			expect(ran.cause).toBeDefined();
			expect(calls()).toStrictEqual(expected);
		}
	});

	it("reads the history where Prisma keeps it: the URL's schema, with a time limit and the certificate checked", async () => {
		setUp([]);
		const url = 'postgresql://owner:secret@ep-cool-1.eu.aws.neon.tech/db?schema=sho"p&sslmode=require';
		expect((await runStep('check', { url })).error).toBeNull();
		expect(asked()).toStrictEqual([
			`connect ${JSON.stringify({
				connectionString: 'postgresql://owner:secret@ep-cool-1.eu.aws.neon.tech/db?schema=sho"p&sslmode=verify-full',
				connectionTimeoutMillis: 15_000,
				query_timeout: 15_000,
			})}`,
			`query SELECT to_regclass($1) IS NOT NULL AS history, EXISTS (SELECT FROM information_schema.tables WHERE table_schema = $2) AS tables ${JSON.stringify(['"sho""p"."_prisma_migrations"', 'sho"p'])}`,
			'query SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack" FROM "sho""p"."_prisma_migrations" []',
			'end',
		]);
	});

	it('stops before anything changes when the app has no Prisma CLI, or a migration has no SQL', async () => {
		setUp([]);
		// Before anything finds prisma here: Node keeps where it found a package.
		rmSync(path.join(repo.root(), 'node_modules/prisma'), { recursive: true });
		const ran = await runStep('migrate');
		expect([ran.error, ran.commands]).toStrictEqual([
			"The `prisma` package isn't installed in this app. Add it: npm install --save-dev prisma",
			[],
		]);

		setUp([]);
		repo.write('prisma/migrations/3_empty/notes.txt', 'no sql here\n');
		expect((await runStep('check')).error).toBe(
			`The migration 3_empty has no migration.sql in ${path.join(repo.root(), 'prisma/migrations')}.`,
		);
	});

	it('says so when pg has no Client', async () => {
		setUp([]);
		repo.write('node_modules/pg/index.js', 'module.exports = { Pool: class {} };\n');
		expect((await runStep('check')).error).toContain(
			"read the database with your app's `pg` package, which isn't installed.",
		);
	});

	it('says when the app has no pg, or the migrate command fails', async () => {
		setUp([]);
		// Before anything loads pg: Node keeps a module it loaded.
		rmSync(path.join(repo.root(), 'node_modules/pg'), { force: true, recursive: true });
		expect((await runStep('check')).error).toContain(
			"read the database with your app's `pg` package, which isn't installed.",
		);

		setUp([]);
		expect(await runStep('migrate', { exitCode: 130 })).toMatchObject({ error: null, exitCode: 130 });
	});
});
