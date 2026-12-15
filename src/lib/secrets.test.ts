import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { isSecretReference, maskCommands, readSecret } from './secrets.js';

const bin = mkdtempSync(path.join(tmpdir(), 'ship-secrets-'));
afterAll(() => {
	rmSync(bin, { force: true, recursive: true });
});

describe('readSecret', () => {
	it('reads env: and cmd: references', async () => {
		const env = { ...process.env, OWVY_SHIP_TEST_TOKEN: 'from-env' };
		await expect(readSecret('env:OWVY_SHIP_TEST_TOKEN', env)).resolves.toBe('from-env');
		await expect(readSecret('cmd:echo " from-command "', env)).resolves.toBe('from-command');
		await expect(readSecret('env:OWVY_SHIP_NOT_SET', env)).rejects.toThrow('OWVY_SHIP_NOT_SET is not set.');
		await expect(readSecret('env:OWVY_SHIP_EMPTY', { ...env, OWVY_SHIP_EMPTY: '' })).rejects.toThrow(
			'OWVY_SHIP_EMPTY is not set.',
		);
	});

	it('runs a command with the environment it is given, and says which command failed', async () => {
		const env = { PATH: process.env['PATH'], ONLY_HERE: 'given' };
		await expect(readSecret('cmd:printf %s "$ONLY_HERE"', env)).resolves.toBe('given');
		const failing = readSecret('cmd:exit 3', env);
		await expect(failing).rejects.toThrow(/^Could not read a secret with `exit 3`: Command failed/);
		await expect(failing).rejects.toHaveProperty('cause.code', 3);
	});

	it('reads an op:// reference with `op read`, naming the reference when it fails', async () => {
		writeFileSync(path.join(bin, 'op'), '#!/bin/sh\n[ "$1" = read ] || exit 9\nprintf "%s\\n" "secret for $2"\n');
		chmodSync(path.join(bin, 'op'), 0o755);
		await expect(readSecret('op://Vault/Item/field', { PATH: `${bin}:/usr/bin:/bin` })).resolves.toBe(
			'secret for op://Vault/Item/field',
		);
		await expect(readSecret('op://Vault/Item/field', { PATH: '/nonexistent' })).rejects.toThrow(
			/^Could not read op:\/\/Vault\/Item\/field from 1Password: /,
		);
	});

	it('tells references from plain text', () => {
		expect(['op://a/b/c', 'env:A', 'cmd:true'].map(isSecretReference)).toStrictEqual([true, true, true]);
		expect(['plain', 'https://op://x', ' env:A'].map(isSecretReference)).toStrictEqual([false, false, false]);
	});
});

describe('maskCommands', () => {
	it('hides each line of a secret in GitHub Actions logs, and nothing elsewhere', () => {
		expect(maskCommands('quiet', {})).toBe('');
		expect(maskCommands('quiet', { GITHUB_ACTIONS: 'false' })).toBe('');
		expect(maskCommands('line one\r\n\n   \nline two', { GITHUB_ACTIONS: 'true' })).toBe(
			'::add-mask::line one\n::add-mask::line two\n',
		);
	});
});
