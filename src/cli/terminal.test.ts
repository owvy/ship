import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CommandError } from '../lib/errors.js';
import { askInTerminal, chooseInTerminal, confirmInTerminal, runInTerminal, signalExitCode } from './terminal.js';

const typed = vi.hoisted(() => ({ answers: [] as string[], closed: 0, questions: [] as string[] }));

const cancelled = Symbol('clack:cancel');
const picked = vi.hoisted(() => ({ answers: [] as unknown[], asked: [] as unknown[] }));

vi.mock('@clack/prompts', () => ({
	isCancel: (value: unknown) => value === cancelled,
	select: async (options: unknown) => {
		picked.asked.push(options);
		return picked.answers.shift();
	},
}));

vi.mock('node:readline/promises', () => ({
	createInterface: () => ({
		close: () => {
			typed.closed += 1;
		},
		question: async (question: string) => {
			typed.questions.push(question);
			return typed.answers.shift() ?? '';
		},
	}),
}));

/** Runs `ask` as if a person sat at the terminal. */
async function withTerminal<Result>(ask: () => Promise<Result>): Promise<Result> {
	const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
	Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
	try {
		return await ask();
	} finally {
		if (tty === undefined) {
			Reflect.deleteProperty(process.stdin, 'isTTY');
		} else {
			Object.defineProperty(process.stdin, 'isTTY', tty);
		}
	}
}

describe('questions', () => {
	beforeEach(() => {
		typed.answers.length = 0;
		typed.questions.length = 0;
		typed.closed = 0;
	});

	it('asks nothing without a terminal', async () => {
		await expect(askInTerminal('Type app: ')).resolves.toBeNull();
		await expect(confirmInTerminal('Deploy?')).resolves.toBe(false);
		expect(typed.questions).toStrictEqual([]);
	});

	it('takes the typed answer without spaces around it, and closes the prompt', async () => {
		typed.answers.push('  app \n');
		await expect(withTerminal(async () => askInTerminal('Type app: '))).resolves.toBe('app');
		expect([typed.questions, typed.closed]).toStrictEqual([['Type app: '], 1]);
	});

	it('takes y or Y as yes and anything else as no', async () => {
		typed.answers.push('y', ' Y ', 'yes', '', 'n');
		const answers = await withTerminal(async () =>
			Promise.all(['A?', 'B?', 'C?', 'D?', 'E?'].map(async (question) => confirmInTerminal(question))),
		);
		expect(answers).toStrictEqual([true, true, false, false, false]);
		expect(typed.questions).toStrictEqual(['A? [y/N] ', 'B? [y/N] ', 'C? [y/N] ', 'D? [y/N] ', 'E? [y/N] ']);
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
			message: 'What?',
			options: [
				{ hint: 'check, deploy, tag and post', label: 'Deploy', value: 'deploy' },
				{ label: 'Show every command', value: 'help' },
			],
		});
	});

	it('stops the command on Ctrl-C or Esc', async () => {
		picked.answers.push(cancelled);
		const stop = withTerminal(async () => chooseInTerminal('What?', choices));
		await expect(stop).rejects.toThrow(new CommandError('Stopped. Nothing was run.'));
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
		await expect(runInTerminal('exit 7', { cwd, env })).resolves.toBe(7);
		await expect(runInTerminal('kill -INT $$', { cwd, env })).resolves.toBe(130);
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
		await expect(running).resolves.toBe(0);
		expect([process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')]).toStrictEqual(before);
	});

	it('fails when the shell cannot start, and stops listening', async () => {
		const before = process.listenerCount('SIGTERM');
		await expect(runInTerminal('true', { cwd: '/nonexistent/ship', env: {} })).rejects.toThrow(/ENOENT/);
		expect(process.listenerCount('SIGTERM')).toBe(before);
	});
});
