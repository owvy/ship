import { maskCommands, readSecret } from './secrets.js';

describe('readSecret', () => {
	it('reads env: and cmd: references', async () => {
		const env = { ...process.env, OWVY_SHIP_TEST_TOKEN: 'from-env' };
		await expect(readSecret('env:OWVY_SHIP_TEST_TOKEN', env)).resolves.toBe('from-env');
		await expect(readSecret('cmd:echo " from-command "', env)).resolves.toBe('from-command');
		await expect(readSecret('env:OWVY_SHIP_NOT_SET', env)).rejects.toThrow('OWVY_SHIP_NOT_SET is not set.');
		await expect(readSecret('cmd:exit 3', env)).rejects.toThrow(/Could not read a secret with `exit 3`/);
	});

	it('names the reference when 1Password can’t read it', async () => {
		await expect(readSecret('op://Vault/Item/field', { PATH: '/nonexistent' })).rejects.toThrow(
			/^Could not read op:\/\/Vault\/Item\/field from 1Password: /,
		);
	});
});

describe('maskCommands', () => {
	it('hides each line of a secret in GitHub Actions logs, and nothing elsewhere', () => {
		expect(maskCommands('quiet', {})).toBe('');
		expect(maskCommands('line one\r\n\nline two', { GITHUB_ACTIONS: 'true' })).toBe(
			'::add-mask::line one\n::add-mask::line two\n',
		);
	});
});
