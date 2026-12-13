import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { processContext } from './context.js';

describe('processContext', () => {
	const root = { path: '' };

	beforeEach(() => {
		root.path = mkdtempSync(path.join(tmpdir(), 'owvy-ship-context-'));
	});

	afterEach(() => {
		rmSync(root.path, { force: true, recursive: true });
	});

	it('runs a command at the root with its own variables and returns its exit code', async () => {
		const context = processContext(root.path, root.path);
		await expect(
			context.runCommand('test "$PWD" = "$EXPECTED" && test "$EXTRA" = yes', { EXPECTED: root.path, EXTRA: 'yes' }),
		).resolves.toBe(0);
		await expect(context.runCommand('exit 4')).resolves.toBe(4);
		await expect(context.runCommand('kill -TERM $$')).resolves.toBe(128);
	});

	it('answers no when nobody can type, as in CI and test workers', async () => {
		const context = processContext(root.path, root.path);
		await expect(context.ask('Key? ')).resolves.toBeNull();
		await expect(context.confirm('Go on?')).resolves.toBe(false);
	});
});
