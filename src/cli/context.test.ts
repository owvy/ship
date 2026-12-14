import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { processContext } from './context.js';

describe('processContext', () => {
	const root = { path: '' };

	beforeEach(() => {
		// realpath: on macOS the temp folder is a symlink (/var is /private/var), and the shell's $PWD is the real path.
		root.path = realpathSync(mkdtempSync(path.join(tmpdir(), 'owvy-ship-context-')));
	});

	afterEach(() => {
		rmSync(root.path, { force: true, recursive: true });
	});

	it('runs a command at the root with its own variables and returns its exit code', async () => {
		const context = processContext(root.path, root.path);
		await expect(
			context.runCommand('test "$(pwd -P)" = "$EXPECTED" && test "$EXTRA" = yes', {
				EXPECTED: root.path,
				EXTRA: 'yes',
			}),
		).resolves.toBe(0);
		await expect(context.runCommand('exit 4')).resolves.toBe(4);
		await expect(context.runCommand('kill -TERM $$')).resolves.toBe(143);
	});

	it('waits out a Ctrl-C while a command runs, and passes a SIGTERM on to it', async () => {
		const context = processContext(root.path, root.path);
		const listeners = process.listenerCount('SIGTERM');
		const running = context.runCommand('sleep 5');
		await new Promise((resolve) => {
			setTimeout(resolve, 100);
		});
		expect(process.listenerCount('SIGTERM')).toBe(listeners + 1);
		process.emit('SIGINT');
		process.emit('SIGTERM');
		await expect(running).resolves.toBe(143);
		expect(process.listenerCount('SIGTERM')).toBe(listeners);
	});

	it('answers no when nobody can type, as in CI and test workers', async () => {
		const context = processContext(root.path, root.path);
		await expect(context.ask('Key? ')).resolves.toBeNull();
		await expect(context.confirm('Go on?')).resolves.toBe(false);
	});
});
