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

	it('keeps what a command prints, and still shows it', async () => {
		const shown = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
		const context = processContext(root.path, root.path);
		const printed = await context.runAndKeep('echo one; sleep 0.1; echo "$EXTRA"; exit 3', { EXTRA: 'žluť' });
		const long = await context.runAndKeep('head -c 250000 /dev/zero | tr "\\0" x; echo; echo last');
		const text = shown.mock.calls.map(([piece]) => String(piece)).join('');
		shown.mockRestore();
		expect(printed).toStrictEqual({ exitCode: 3, output: 'one\nžluť\n' });
		expect(text).toContain('one\nžluť\n');
		expect(long.output).toHaveLength(100_000);
		expect(long.output.endsWith('x\nlast\n')).toBe(true);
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

	it('masks each secret it reads in GitHub Actions, and gives commands and config the environment it was given', async () => {
		const written: string[] = [];
		vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
			written.push(String(text));
			return true;
		});
		const env = {
			GITHUB_ACTIONS: 'true',
			GITHUB_REPOSITORY: 'acme/ci',
			PATH: process.env['PATH'],
			TOKEN: 'one\n\ntwo',
		};
		const context = processContext(root.path, root.path, env);
		await expect(context.plugins.readSecret('env:TOKEN')).resolves.toBe('one\n\ntwo');
		context.print('done');
		expect(written).toStrictEqual(['::add-mask::one\n::add-mask::two\n', 'done\n']);
		await expect(context.plugins.exec('printenv', ['GITHUB_REPOSITORY'])).resolves.toBe('acme/ci\n');
		// No git repository here, so no origin: the repository comes from GITHUB_REPOSITORY.
		await expect(context.loadConfig()).resolves.toMatchObject({ repository: 'acme/ci' });

		written.length = 0;
		processContext(root.path, root.path, { TOKEN: 'quiet' }).mask('quiet');
		expect(written).toStrictEqual([]);
	});

	it('prints errors to stderr, tells the time, and reads the repository from origin', async () => {
		const written: string[] = [];
		const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
			written.push(String(text));
			return true;
		});
		const context = processContext(root.path, root.path, { PATH: process.env['PATH'] });
		context.error('Broke.');
		stderr.mockRestore();
		expect(written).toStrictEqual(['Broke.\n']);

		const before = Date.now();
		const now = context.now().getTime();
		expect(now >= before && now <= Date.now()).toBe(true);

		await context.git('init', '-q');
		await context.git('remote', 'add', 'origin', 'git@github.com:acme/from-origin.git');
		await expect(context.loadConfig()).resolves.toMatchObject({ repository: 'acme/from-origin' });
	});
});
