import { createHash } from 'node:crypto';

import {
	type AppliedMigration,
	historyProblem,
	historyTable,
	matchesChecksum,
	pgUrl,
	urlProblem,
} from './prisma-history.js';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const script = (name: string): string => `CREATE TABLE "${name}" ();\n`;
const applied = (name: string, more: Partial<AppliedMigration> = {}): AppliedMigration => ({
	checksum: sha(script(name)),
	finished: true,
	name,
	rolledBack: false,
	...more,
});
const local = ['1_init', '2_pets', '3_visits'].map((name) => ({ name, sql: script(name) }));

describe('historyProblem', () => {
	it('takes a database behind the repo, or empty', () => {
		expect(historyProblem([applied('1_init'), applied('2_pets')], local)).toBeNull();
		expect(historyProblem([], local)).toBeNull();
	});

	it('stops on a migration the repo lacks, one that failed, or one that changed', () => {
		expect(historyProblem([applied('1_init'), applied('9_gone')], local)).toBe("it has 9_gone, which the repo doesn't");
		expect(historyProblem([applied('1_init', { finished: false })], local)).toBe('1_init failed on it');
		expect(historyProblem([applied('2_pets', { checksum: 'other' })], local)).toBe(
			'2_pets changed since it was applied',
		);
	});

	it('leaves out migrations marked rolled back', () => {
		expect(
			historyProblem([applied('9_gone', { finished: false, rolledBack: true }), applied('1_init')], local),
		).toBeNull();
	});
});

describe('matchesChecksum', () => {
	const sql = 'CREATE TABLE a ();\nCREATE TABLE b ();\n';

	it('matches the SQL as it is, or with the other line endings', () => {
		expect(matchesChecksum(sql, sha(sql))).toBe(true);
		expect(matchesChecksum(sql.replaceAll('\n', '\r\n'), sha(sql))).toBe(true);
		expect(matchesChecksum(sql, sha(sql.replaceAll('\n', '\r\n')))).toBe(true);
		expect(matchesChecksum(`${sql}-- more\n`, sha(sql))).toBe(false);
	});

	it('hashes the file byte for byte, also where it is not UTF-8', () => {
		const bytes = Buffer.from([45, 45, 233, 10]);
		expect(matchesChecksum(bytes.toString('latin1'), createHash('sha256').update(bytes).digest('hex'))).toBe(true);
	});

	it('matches a checksum Prisma wrote without leading zeros', () => {
		const bytes = createHash('sha256').update(sql).digest();
		const old = [...bytes].map((byte) => byte.toString(16)).join('');
		expect(old).not.toBe(sha(sql));
		expect(matchesChecksum(sql, old)).toBe(true);
		expect(matchesChecksum(sql, sha(sql).toUpperCase())).toBe(false);
	});
});

describe('urlProblem', () => {
	it('takes a direct Postgres URL', () => {
		expect(urlProblem('postgresql://owner:pw@ep-cool-1.eu.aws.neon.tech/db', ['app'])).toBeNull();
		expect(urlProblem('postgres://postgres:pw@db.abc.supabase.co:5432/postgres', [])).toBeNull();
		// A session pooler holds the lock, and a port alone says nothing about another host.
		expect(urlProblem('postgres://u:pw@aws-0-eu.pooler.supabase.com:5432/postgres', [])).toBeNull();
		expect(urlProblem('postgres://u:pw@db.internal.example.com:6543/app?pgbouncer=false', [])).toBeNull();
		expect(urlProblem('postgres://u:pw@db.my-pooler.example.com/app')).toBeNull();
		expect(urlProblem('postgres://u:pw@db.supabase.com.example.org:6543/app')).toBeNull();
	});

	it('says what is wrong, never the URL', () => {
		const cases: [string, string][] = [
			['', 'the migration URL is empty.'],
			['not a url', "the migration URL isn't a valid URL."],
			['mysql://u:secret@h/db', "the migration URL isn't a postgresql:// URL."],
			[
				'postgresql://owner:secret@ep-cool-1-pooler.eu.aws.neon.tech/db',
				"the migration URL is Neon's pooled connection",
			],
			[
				'postgres://u:secret@aws-0-eu.pooler.supabase.com:6543/postgres',
				"the migration URL is Supabase's transaction pooler",
			],
			['postgres://u:secret@db.abc.supabase.co:6543/postgres', "the migration URL is Supabase's transaction pooler"],
			['postgres://u:secret@db.example.com/app?pgbouncer=true', 'the migration URL is marked pgbouncer=true'],
			['postgresql://%E0%A4%A:secret@db.example.com/app', "the migration URL isn't a valid URL."],
			[
				'postgresql://owner:secret@db.example.com/app?user=app_user',
				'the migration URL connects as app_user, which this app keeps from changing tables.',
			],
			[
				'postgresql://app%5Fuser:secret@ep-cool-1.neon.tech/db',
				'the migration URL connects as app_user, which this app keeps from changing tables.',
			],
		];
		for (const [url, message] of cases) {
			const problem = urlProblem(url, ['app_user']);
			expect(problem?.startsWith(message)).toBe(true);
			expect(problem).not.toContain('secret');
		}
	});

	it('only refuses the users it is given', () => {
		expect(urlProblem('postgresql://owner:pw@h/db', ['app_user'])).toBeNull();
		expect(urlProblem('postgresql://app_user:pw@h:6544/db', [])).toBeNull();
	});
});

describe('historyTable', () => {
	it("is in the URL's schema, or public, quoted for SQL", () => {
		expect(historyTable('postgresql://o:pw@h/db')).toStrictEqual({
			schema: 'public',
			table: '"public"."_prisma_migrations"',
		});
		expect(historyTable('postgresql://o:pw@h/db?schema=sho%22p')).toStrictEqual({
			schema: 'sho"p',
			table: '"sho""p"."_prisma_migrations"',
		});
	});
});

describe('pgUrl', () => {
	it('says verify-full where pg reads it so, and changes nothing else', () => {
		const cases: [string, string][] = [
			['postgresql://o:pw@h/db?sslmode=require', 'postgresql://o:pw@h/db?sslmode=verify-full'],
			['postgresql://o:pw@h/db?a=1&sslmode=prefer&b=2', 'postgresql://o:pw@h/db?a=1&sslmode=verify-full&b=2'],
			['postgresql://o:pw@h/db?sslmode=verify-ca', 'postgresql://o:pw@h/db?sslmode=verify-full'],
			['postgresql://o:pw@h/db?sslmode=disable', 'postgresql://o:pw@h/db?sslmode=disable'],
			['postgresql://o:pw@h/db?sslmode=required', 'postgresql://o:pw@h/db?sslmode=required'],
			['postgresql://o:pw@h/db?nosslmode=require', 'postgresql://o:pw@h/db?nosslmode=require'],
			['postgresql://sslmode=require:pw@h/db', 'postgresql://sslmode=require:pw@h/db'],
		];
		for (const [url, expected] of cases) {
			expect(pgUrl(url)).toBe(expected);
		}
	});
});
