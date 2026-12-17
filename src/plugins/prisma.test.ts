import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import type { StepOption } from '../config/config.js';

import { useTestRepo } from '../test/repo.js';
import { prismaMigrations, type PrismaOptions } from './prisma.js';

const repo = useTestRepo();

const ownerUrl = 'postgresql://owner:secret@ep-cool-1.eu.aws.neon.tech/db';

/**
 * A stand-in for the app's `pg`. Its one table is fake-db.json: rows, null
 * for no table yet, or { "error": ... } for a query that fails. Each call
 * goes on fake-db.log, so tests see the connection end.
 */
const fakePg = `
const { appendFileSync, readFileSync } = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const log = (line) => appendFileSync(path.join(root, 'fake-db.log'), line + '\\n');
class Client {
	constructor({ connectionString }) { this.url = connectionString; }
	async connect() { log('connect'); if (this.url.includes('down')) throw new Error('connect ECONNREFUSED 127.0.0.1:5432'); }
	async query(sql) {
		log('query ' + sql);
		const table = JSON.parse(readFileSync(path.join(root, 'fake-db.json'), 'utf8'));
		if (!/^SELECT .+ FROM _prisma_migrations$/.test(sql)) { throw new Error('syntax error'); }
		if (table === null) { throw Object.assign(new Error('relation "_prisma_migrations" does not exist'), { code: '42P01' }); }
		if (!Array.isArray(table)) { throw typeof table.error === 'string' ? table.error : Object.assign(new Error(table.error.message), table.error); }
		return { rows: table };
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
	repo.write('fake-db.json', JSON.stringify(table));
	rmSync(path.join(repo.root(), 'fake-db.log'), { force: true });
}

/** What the fake database was asked, in order, with the query shortened. */
const calls = (): string[] =>
	readFileSync(path.join(repo.root(), 'fake-db.log'), 'utf8')
		.trim()
		.split('\n')
		.map((line) => (line.startsWith('query SELECT ') ? 'query' : line));

/** Prisma's checksum of a migration.sql. */
const sha = async (text: string): Promise<string> =>
	(await import('node:crypto')).createHash('sha256').update(text).digest('hex');

/** What one run of a step did: its output, waits, commands and what it threw. */
interface Ran {
	readonly commands: (readonly [string, Readonly<Record<string, string>> | undefined])[];
	readonly error: string | null;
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

	const ran: Ran = { commands: [], error: null, output: [], waits: [] };
	try {
		await step.run({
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
		return ran;
	} catch (error) {
		return { ...ran, error: error instanceof Error ? error.message : String(error) };
	}
}

describe('prismaMigrations', () => {
	it('gives two code steps that read the URL it is given', () => {
		const { check, migrate } = prismaMigrations({ url: 'op://Acme/Live/DATABASE_URL_UNPOOLED' });
		for (const step of [check, migrate]) {
			expect(step).toMatchObject({ env: { DATABASE_URL: 'op://Acme/Live/DATABASE_URL_UNPOOLED' } });
		}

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
			output: ["The database's migration history matches the repo: 1 migration applied, 1 to apply."],
			waits: ["Reading the database's migration history"],
		});
		expect(calls()).toStrictEqual(['connect', 'query', 'end']);

		const migrate = await runStep('migrate', { notUsers: ['app_user', 'other'] });
		expect([migrate.error, migrate.commands]).toStrictEqual([
			null,
			[['npx --no-install prisma migrate deploy', { DATABASE_URL: ownerUrl }]],
		]);
	});

	it('takes an empty database, another migrations folder and a URL with no user', async () => {
		setUp(null, 'db/migrations');
		const check = await runStep('check', {
			migrations: 'db/migrations',
			notUsers: ['app_user'],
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
			[{ notUsers: ['app_user', 'owner'] }, 'Stopped before migrating: the migration URL connects as owner'],
			[{ url: '' }, 'Stopped before migrating: the migration URL is empty.'],
			[{ url: null }, 'Stopped before migrating: the migration URL is empty.'],
			[{ migrations: 'nowhere' }, 'There is no migrations folder at'],
			[{ url: 'postgresql://owner:secret@down.example/db' }, 'connect ECONNREFUSED'],
		];
		for (const [options, message] of cases) {
			const ran = await runStep('migrate', options);
			expect(ran.error?.startsWith(message)).toBe(true);
			expect([ran.error, ...ran.output].join('')).not.toContain('secret');
			expect(ran.commands).toStrictEqual([]);
		}
	});

	it('passes on a failed query, after closing the connection', async () => {
		const cases: [unknown, string][] = [
			[
				{ error: { code: '42501', message: 'permission denied for table _prisma_migrations' } },
				'permission denied for table _prisma_migrations',
			],
			[{ error: 'Connection terminated unexpectedly' }, 'Connection terminated unexpectedly'],
		];
		for (const [table, message] of cases) {
			setUp(table);
			const ran = await runStep('migrate');
			expect([ran.error, ran.commands]).toStrictEqual([message, []]);
			expect(calls()).toStrictEqual(['connect', 'query', 'end']);
		}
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
		rmSync(path.join(repo.root(), 'node_modules'), { force: true, recursive: true });
		expect((await runStep('check')).error).toContain(
			"read the database with your app's `pg` package, which isn't installed.",
		);

		setUp([]);
		expect((await runStep('migrate', { exitCode: 1 })).error).toBe(
			'`npx --no-install prisma migrate deploy` failed (exit code 1).',
		);
	});
});
