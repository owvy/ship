import { describe, expect, it } from 'vitest';

import { parseArguments, revision } from './arguments.js';

const accepted = { switches: ['--yes', '--preview'], values: ['--file', '--confirm'] };

describe('parseArguments', () => {
	it('splits switches, values and positional arguments', () => {
		const { flags, positional, values } = parseArguments(
			['app', '--yes', '--file', '.env', '--confirm=app', '--', '--not-a-flag'],
			accepted,
		);
		expect([...flags]).toStrictEqual(['--yes']);
		expect(Object.fromEntries(values)).toStrictEqual({ '--confirm': 'app', '--file': '.env' });
		expect(positional).toStrictEqual(['app', '--not-a-flag']);
	});

	it('refuses a flag the command does not take, and suggests the one meant', () => {
		expect(() => parseArguments(['app', '--preveiw'], accepted)).toThrow(
			'Unknown flag --preveiw. Did you mean --preview? It takes: --yes, --preview, --file, --confirm.',
		);
		expect(() => parseArguments(['--everything'], accepted)).toThrow(/^Unknown flag --everything\. It takes: /);
		expect(() => parseArguments(['app', '--yes'])).toThrow('Unknown flag --yes. This command takes no flags.');
		expect(() => parseArguments(['-y'], accepted)).toThrow(/^Unknown flag -y\./);
	});

	it('says when a value is missing or not wanted', () => {
		expect(() => parseArguments(['--file'], accepted)).toThrow('--file needs a value.');
		expect(() => parseArguments(['--file', '--yes'], accepted)).toThrow('--file needs a value.');
		expect(() => parseArguments(['--yes=no'], accepted)).toThrow('--yes takes no value.');
		expect(() => parseArguments(['app', '--file'], accepted)).toThrow('--file needs a value.');
		// Flags used right are not blamed for a wrong one after them.
		expect(() => parseArguments(['--file', '.env', '--confirm=app', '--bogus'], accepted)).toThrow(
			/^Unknown flag --bogus\./,
		);
	});
});

describe('revision', () => {
	it('refuses a revision git could read as an option', () => {
		expect(revision('main', 'The base')).toBe('main');
		expect(() => revision('--output=x', 'The base')).toThrow(
			'The base must be a commit, branch or tag, not "--output=x".',
		);
		expect(() => revision('', 'The head')).toThrow('The head must be a commit, branch or tag, not "".');
		expect(revision('v1.2-rc', 'The base')).toBe('v1.2-rc');
	});
});
