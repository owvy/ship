import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CommandError } from '../lib/errors.js';
import {
	askInTerminal,
	chooseInTerminal,
	confirmInTerminal,
	runInTerminal,
	signalExitCode,
	waitInTerminal,
} from './terminal.js';

const cancelled = Symbol('clack:cancel');
/** What each clack question was asked, and the answers it takes in turn. */
const picked = vi.hoisted(() => {
	const state = { answers: [] as unknown[], asked: [] as { kind: string; options: unknown }[] };
	const answering =
		(kind: string) =>
		async (options: unknown): Promise<unknown> => {
			state.asked.push({ kind, options });
			return state.answers.shift();
		};
	return Object.assign(state, { answering });
});
/** What clack's spinner showed, and the options it was made with. */
const spun = vi.hoisted(() => {
	const state = { made: [] as unknown[], shown: [] as string[] };
	const spinner = (options: unknown) => {
		state.made.push(options);
		return {
			error: (label: string) => {
				state.shown.push(`error ${label}`);
			},
			start: (label: string) => {
				state.shown.push(`start ${label}`);
			},
			stop: (label: string) => {
				state.shown.push(`stop ${label}`);
			},
		};
	};
	return Object.assign(state, { spinner });
});

vi.mock('@clack/prompts', () => ({
	confirm: picked.answering('confirm'),
	isCancel: (value: unknown) => value === cancelled,
	select: picked.answering('select'),
	spinner: spun.spinner,
	text: picked.answering('text'),
}));

/** Runs `ask` as if a person sat at the terminal, or, with `tty` false, as if none did. */
async function withTerminal<Result>(ask: () => Promise<Result>, tty = true): Promise<Result> {
	const streams = [process.stdin, process.stdout];
	const before = streams.map((stream) => Object.getOwnPropertyDescriptor(stream, 'isTTY'));
	for (const stream of streams) {
		Object.defineProperty(stream, 'isTTY', { configurable: true, value: tty });
	}
	try {
		return await ask();
	} finally {
		for (const [index, stream] of streams.entries()) {
			const descriptor = before[index];
			if (descriptor === undefined) {
				Reflect.deleteProperty(stream, 'isTTY');
			} else {
				Object.defineProperty(stream, 'isTTY', descriptor);
			}
		}
	}
}

describe('questions', () => {
	beforeEach(() => {
		picked.answers.length = 0;
		picked.asked.length = 0;
	});

	it('asks nothing without a terminal', async () => {
		await expect(askInTerminal('Type app: ')).resolves.toBeNull();
		await expect(confirmInTerminal('Deploy?')).resolves.toBe(false);
		expect(picked.asked).toStrictEqual([]);
	});

	it('takes the typed answer without spaces around it; Ctrl-C answers nothing', async () => {
		picked.answers.push('  app \n', cancelled);
		const question = '\nDeploy to app: www.fotim.app\nType app to go on: ';
		await expect(withTerminal(async () => askInTerminal(question))).resolves.toBe('app');
		await expect(withTerminal(async () => askInTerminal('Type app to go on: '))).resolves.toBe('');
		expect(picked.asked[0]).toStrictEqual({
			kind: 'text',
			options: { message: 'Deploy to app: www.fotim.app\nType app to go on' },
		});
	});

	it('takes only yes as yes, with no picked until changed', async () => {
		picked.answers.push(true, false, cancelled);
		const answers = await withTerminal(async () =>
			Promise.all(['\nA?', 'B?', 'C?'].map(async (question) => confirmInTerminal(question))),
		);
		expect(answers).toStrictEqual([true, false, false]);
		expect(picked.asked.map(({ options }) => options)).toStrictEqual([
			{ initialValue: false, message: 'A?' },
			{ initialValue: false, message: 'B?' },
			{ initialValue: false, message: 'C?' },
		]);
	});
});

describe('chooseInTerminal', () => {
	const choices = [
		{ hint: 'check, deploy, tag and post', label: 'Deploy', value: 'deploy' },
		{ label: 'Show every command', value: 'help' },
	] as const;

	beforeEach(() => {
		picked.answers.length = 0;
		picked.asked.length = 0;
	});

	it('asks nothing without a terminal', async () => {
		await expect(chooseInTerminal('What?', choices)).resolves.toBeNull();
		expect(picked.asked).toStrictEqual([]);
	});

	it("shows each choice with its hint, and gives back the picked one's value", async () => {
		picked.answers.push('help', 'not offered');
		await expect(withTerminal(async () => chooseInTerminal('What?', choices))).resolves.toBe('help');
		await expect(withTerminal(async () => chooseInTerminal('What?', choices))).resolves.toBeNull();
		expect(picked.asked[0]).toStrictEqual({
			kind: 'select',
			options: {
				message: 'What?',
				options: [
					{ hint: 'check, deploy, tag and post', label: 'Deploy', value: 'deploy' },
					{ label: 'Show every command', value: 'help' },
				],
			},
		});
	});

	it('stops the command on Ctrl-C or Esc', async () => {
		picked.answers.push(cancelled);
		const stop = withTerminal(async () => chooseInTerminal('What?', choices));
		await expect(stop).rejects.toThrow(new CommandError('Stopped. Nothing was run.'));
	});
});

describe('waitInTerminal', () => {
	beforeEach(() => {
		spun.made.length = 0;
		spun.shown.length = 0;
	});

	it('only runs the work without a terminal, so logs stay plain', async () => {
		const plain = withTerminal(async () => waitInTerminal('Reading vault/app', async () => 'values'), false);
		await expect(plain).resolves.toBe('values');
		expect(spun.shown).toStrictEqual([]);
	});

	it('turns while the work runs, then stops with its label', async () => {
		await expect(withTerminal(async () => waitInTerminal('Reading vault/app', async () => 'values'))).resolves.toBe(
			'values',
		);
		expect(spun.shown).toStrictEqual(['start Reading vault/app', 'stop Reading vault/app']);
	});

	it('marks the label failed and passes the error on', async () => {
		const failing = withTerminal(async () =>
			waitInTerminal('Posting to #release', async () => {
				throw new Error('Slack said no');
			}),
		);
		await expect(failing).rejects.toThrow('Slack said no');
		expect(spun.shown).toStrictEqual(['start Posting to #release', 'error Posting to #release']);
	});

	it('stops ship at once on Ctrl-C, as it would without a spinner', async () => {
		const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
		try {
			await withTerminal(async () => waitInTerminal('Reading', async () => null));
			const [options] = spun.made as [{ onCancel: () => void }];
			options.onCancel();
			expect(exit).toHaveBeenCalledWith(130);
		} finally {
			exit.mockRestore();
		}
	});
});

describe('runInTerminal', () => {
	const folders: string[] = [];
	afterAll(() => {
		for (const folder of folders) {
			rmSync(folder, { force: true, recursive: true });
		}
	});

	it('gives a shell its exit code, or 128 plus the signal that stopped it', async () => {
		const cwd = mkdtempSync(path.join(tmpdir(), 'ship-terminal-'));
		folders.push(cwd);
		const env = { PATH: process.env['PATH'] };
		await expect(runInTerminal('exit 7', { cwd, env })).resolves.toStrictEqual({ exitCode: 7, output: '' });
		await expect(runInTerminal('kill -INT $$', { cwd, env })).resolves.toStrictEqual({ exitCode: 130, output: '' });
		expect([signalExitCode('SIGTERM'), signalExitCode('SIGKILL')]).toStrictEqual([143, 137]);
	});

	it('listens for Ctrl-C and SIGTERM only while the command runs', async () => {
		const cwd = mkdtempSync(path.join(tmpdir(), 'ship-terminal-'));
		folders.push(cwd);
		const before = [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')];
		const running = runInTerminal('exit 0', { cwd, env: { PATH: process.env['PATH'] } });
		expect([process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')]).toStrictEqual(
			before.map((count) => count + 1),
		);
		await expect(running).resolves.toStrictEqual({ exitCode: 0, output: '' });
		expect([process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')]).toStrictEqual(before);
	});

	it('fails when the shell cannot start, and stops listening', async () => {
		const before = process.listenerCount('SIGTERM');
		await expect(runInTerminal('true', { cwd: '/nonexistent/ship', env: {} })).rejects.toThrow(/ENOENT/);
		expect(process.listenerCount('SIGTERM')).toBe(before);
	});
});
