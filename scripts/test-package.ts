// Installs the packed package into a new app and uses it there, the way an
// app would: catches a file missing from `files`, a broken `exports` entry
// or a bin that can't start, before anything is published. Run after
// `npm run build`; it needs the npm registry for the package's dependencies.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const packageRoot = path.resolve(import.meta.dirname, '..');
const work = mkdtempSync(path.join(tmpdir(), 'owvy-ship-package-'));
const app = path.join(work, 'app');

// Under `npm publish` this runs as a lifecycle script, and npm passes its own
// settings down as npm_* variables (npm_config_dry_run, npm_config_json, ...).
// The npm commands here must not inherit them, or `npm pack` acts like the
// publish around it: a dry run writes no tarball.
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/iu.test(name)));

function run(command: string, commandArguments: readonly string[], cwd = app): string {
	return execFileSync(command, commandArguments, {
		cwd,
		encoding: 'utf8',
		env: environment,
		stdio: ['ignore', 'pipe', 'pipe'],
	});
}

function check(condition: boolean, what: string): void {
	if (!condition) {
		throw new Error(`Package test failed: ${what}`);
	}

	console.log(`ok  ${what}`);
}

try {
	// The tarball is found on disk, not in npm pack's --json output, whose shape
	// differs between npm versions (a list in npm 10, an object by name in later ones).
	run('npm', ['pack', '--pack-destination', work], packageRoot);
	const tarballs = readdirSync(work).filter((name) => name.endsWith('.tgz'));
	const tarball = tarballs.length === 1 ? tarballs[0] : undefined;
	check(typeof tarball === 'string', 'npm pack made a tarball');

	run('git', ['init', '--quiet', '--bare', '-b', 'main', path.join(work, 'origin.git')], work);
	mkdirSync(app);
	run('git', ['init', '--quiet', '-b', 'main']);
	run('git', ['remote', 'add', 'origin', path.join(work, 'origin.git')]);
	writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'app', private: true }));
	writeFileSync(path.join(app, '.gitignore'), 'node_modules\n');
	run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', path.join(work, String(tarball))]);
	const installed = readdirSync(path.join(app, 'node_modules')).filter((name) => !name.startsWith('.'));
	check(installed.join(' ') === '@owvy', 'installing ship adds no other packages (zod and @clack/prompts are bundled)');
	const shipped = readdirSync(path.join(app, 'node_modules/@owvy/ship/dist'));
	check(
		shipped.every((name) => !name.endsWith('.map')),
		'dist has no source maps',
	);

	const bin = path.join(app, 'node_modules/.bin/owvy-ship');
	check(run(bin, ['--help']).includes('Usage:'), 'the owvy-ship bin starts');

	run(bin, ['init']);
	for (const file of ['ship.config.ts', 'changelog/HISTORY.md', 'changelog/README.md']) {
		check(existsSync(path.join(app, file)), `init writes ${file}`);
	}

	for (const skill of ['release-notes', 'release-screenshots', 'ship-deploy']) {
		const file = `node_modules/@owvy/ship/skills/${skill}/SKILL.md`;
		check(existsSync(path.join(app, file)), `the ${skill} skill ships where skills sync finds it`);
	}

	const exported = run('node', [
		'--input-type=module',
		'-e',
		"import('@owvy/ship').then((m) => console.log(typeof m.defineConfig))",
	]);
	check(exported.trim() === 'function', 'import @owvy/ship gives defineConfig');

	const plugins = run('node', [
		'--input-type=module',
		'-e',
		"import('@owvy/ship/plugins').then((m) => console.log([m.onePasswordKeys, m.vercel].map((each) => typeof each).join(' ')))",
	]);
	check(plugins.trim() === 'function function', 'import @owvy/ship/plugins gives onePasswordKeys and vercel');

	run('git', ['add', '-A']);
	run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'Start']);
	run('git', ['push', '--quiet', 'origin', 'main']);
	// Like most apps, this one has no "type": "module", which makes Node warn about ship.config.ts.
	const pending = spawnSync(bin, ['pending', 'production'], { cwd: app, encoding: 'utf8', env: environment });
	check(
		pending.stdout.includes('No deploy of example.com is recorded yet'),
		"pending loads the app's ship.config.ts with the installed package",
	);
	check(pending.stderr === '', 'no Node warning about ship.config.ts in an app without "type": "module"');
	check(
		run(bin, ['deploy', 'production', '--dry-run']).includes('Dry run: what `deploy` would do.'),
		'deploy --dry-run prints the plan',
	);
} finally {
	rmSync(work, { force: true, recursive: true });
}

console.log('The packed package works in a new app.');
