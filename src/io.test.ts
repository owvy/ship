import { readSecret } from './io.js';

describe('readSecret', () => {
	it('reads env: and cmd: references', async () => {
		vi.stubEnv('OWVY_SHIP_TEST_TOKEN', 'from-env');
		await expect(readSecret('env:OWVY_SHIP_TEST_TOKEN')).resolves.toBe('from-env');
		await expect(readSecret('cmd:echo " from-command "')).resolves.toBe('from-command');
		await expect(readSecret('env:OWVY_SHIP_NOT_SET')).rejects.toThrow('OWVY_SHIP_NOT_SET is not set.');
		await expect(readSecret('cmd:exit 3')).rejects.toThrow(/Could not read a secret with `exit 3`/);
	});
});
