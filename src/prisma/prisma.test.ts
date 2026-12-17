import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { main } from '../cli/main.js';
import { useTestRepo } from '../test/repo.js';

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

const run = () => repo.context({ env: { DATABASE_URL: ownerUrl } });

describe('prisma check and migrate', () => {
	it('checks the history, then migrates', async () => {
		setUp([
			{ checksum: 'old', finished: false, name: '9_tried', rolledBack: true },
			{ checksum: await sha('CREATE TABLE a ();\n'), finished: true, name: '1_init', rolledBack: false },
		]);
		const check = run();
		expect([await main(['prisma', 'check'], check), ...check.errors]).toStrictEqual([0]);
		expect(check.output.join('')).toBe(
			"The database's migration history matches the repo: 1 migration applied, 1 to apply.",
		);
		expect(repo.commands).toStrictEqual([]);
		expect(calls()).toStrictEqual(['connect', 'query', 'end']);

		const migrate = run();
		expect([
			await main(['prisma', 'migrate', '--not-user', 'app_user, other'], migrate),
			...migrate.errors,
		]).toStrictEqual([0]);
		expect(repo.commands).toStrictEqual(['npx --no-install prisma migrate deploy']);
		expect(migrate.waits).toStrictEqual(["Reading the database's migration history"]);
	});

	it('takes an empty database, another migrations folder and a URL with no user', async () => {
		setUp(null, 'db/migrations');
		const check = repo.context({ env: { DATABASE_URL: 'postgresql://ep-cool-1.eu.aws.neon.tech/db' } });
		expect([
			await main(['prisma', 'check', '--migrations', 'db/migrations', '--not-user', 'app_user,'], check),
			...check.errors,
		]).toStrictEqual([0]);
		expect(check.output.join('')).toContain('0 migrations applied, 2 to apply.');
	});

	it('stops before migrating, never printing the URL', async () => {
		setUp([{ checksum: 'changed', finished: true, name: '1_init', rolledBack: false }]);
		const cases: [string[], null | string, string][] = [
			[
				['prisma', 'migrate'],
				ownerUrl,
				"Stopped before migrating: the database's migration history doesn't match the repo: 1_init changed since it was applied. Nothing was changed; fix the database by hand.",
			],
			[
				['prisma', 'migrate', '--not-user', 'app_user, owner'],
				ownerUrl,
				'Stopped before migrating: DATABASE_URL connects as owner',
			],
			[['prisma', 'migrate'], '', 'Stopped before migrating: DATABASE_URL is empty.'],
			[['prisma', 'migrate'], null, 'Stopped before migrating: DATABASE_URL is empty.'],
			[['prisma', 'check', '--migrations', 'nowhere'], ownerUrl, 'There is no migrations folder at'],
			[['prisma', 'check'], 'postgresql://owner:secret@down.example/db', 'owvy-ship: connect ECONNREFUSED'],
			[['prisma'], ownerUrl, 'Usage: owvy-ship prisma check|migrate'],
			[['prisma', 'check', 'extra'], ownerUrl, 'Usage: owvy-ship prisma check|migrate'],
			[['prisma', 'deploy'], ownerUrl, 'Usage: owvy-ship prisma check|migrate'],
		];
		for (const [argv, url, message] of cases) {
			const each = repo.context({ env: url === null ? {} : { DATABASE_URL: url } });
			expect(await main(argv, each)).toBe(1);
			expect(each.errors.join('').startsWith(message)).toBe(true);
			expect([...each.errors, ...each.output].join('')).not.toContain('secret');
		}

		expect(repo.commands).toStrictEqual([]);
	});

	it('passes on a failed query, after closing the connection', async () => {
		const cases: [unknown, string][] = [
			[
				{ error: { code: '42501', message: 'permission denied for table _prisma_migrations' } },
				'owvy-ship: permission denied for table _prisma_migrations',
			],
			[{ error: 'Connection terminated unexpectedly' }, 'owvy-ship: Connection terminated unexpectedly'],
		];
		for (const [table, message] of cases) {
			setUp(table);
			const each = run();
			expect([await main(['prisma', 'migrate'], each), ...each.errors]).toStrictEqual([1, message]);
			expect(calls()).toStrictEqual(['connect', 'query', 'end']);
		}

		expect(repo.commands).toStrictEqual([]);
	});

	it('says so when pg has no Client', async () => {
		setUp([]);
		repo.write('node_modules/pg/index.js', 'module.exports = { Pool: class {} };\n');
		const each = run();
		expect(await main(['prisma', 'check'], each)).toBe(1);
		expect(each.errors.join('')).toContain("reads the database with your app's `pg` package, which isn't installed.");
	});

	it('says when the app has no pg, or the migrate command fails', async () => {
		setUp([]);
		// Before anything loads pg: Node keeps a module it loaded.
		rmSync(path.join(repo.root(), 'node_modules'), { force: true, recursive: true });
		const noPg = run();
		expect(await main(['prisma', 'check'], noPg)).toBe(1);
		expect(noPg.errors.join('')).toContain("reads the database with your app's `pg` package, which isn't installed.");

		setUp([]);
		const failing = { ...run(), runCommand: async () => 1 };
		expect(await main(['prisma', 'migrate'], failing)).toBe(1);
		expect(failing.errors.join('')).toBe('`npx --no-install prisma migrate deploy` failed (exit code 1).');
	});
});
