import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { CommandError, type Context } from './context.js';

// Each installed SKILL.md ends with a stamp: the package version it came
// from and a hash of its text. That tells a skill that is out of date (the
// package has a newer text) from one someone edited by hand (its text no
// longer matches its own hash), so an update never overwrites local edits.

/** What an installed skill is, compared with this version of the package. */
type SkillState = 'current' | 'edited' | 'missing' | 'stale' | 'unmanaged';

interface SkillStatus {
	readonly relative: string;
	readonly shipped: string;
	readonly state: SkillState;
	/** The package version the installed copy came from, when stamped. */
	readonly version: string | null;
}

const stampPattern = /<!-- @owvy\/ship (?<version>[^\s>]+) (?<hash>[\da-f]{12}) -->\n?$/;

/** A hash that ignores whitespace, so a formatter reflowing the file isn't an edit. */
const hashOf = (text: string): string =>
	createHash('sha256').update(text.replaceAll(/\s+/g, '')).digest('hex').slice(0, 12);

/** The skill as installed: its text, then the stamp. */
export const stamped = (text: string, version: string): string =>
	`${text.trimEnd()}\n\n<!-- @owvy/ship ${version} ${hashOf(text)} -->\n`;

function stateOf(installed: string | null, shipped: string): { state: SkillState; version: string | null } {
	if (installed === null) {
		return { state: 'missing', version: null };
	}

	const match = stampPattern.exec(installed);
	const version = match?.groups?.['version'] ?? null;
	const hash = match?.groups?.['hash'];
	if (match === null || hash === undefined) {
		return { state: 'unmanaged', version };
	}

	if (hashOf(installed.slice(0, match.index)) !== hash) {
		return { state: 'edited', version };
	}

	return { state: hash === hashOf(shipped) ? 'current' : 'stale', version };
}

async function packageVersion(context: Context): Promise<string> {
	const manifest: unknown = JSON.parse(await readFile(path.join(context.packageRoot, 'package.json'), 'utf8'));
	return typeof manifest === 'object' && manifest !== null && 'version' in manifest
		? String(manifest.version)
		: '0.0.0';
}

/** Every skill this package ships, in every configured folder, with its state. */
async function skillStatuses(context: Context, folders?: readonly string[]): Promise<SkillStatus[]> {
	const { skills } = folders === undefined ? await context.loadConfig() : { skills: { folders } };
	const source = path.join(context.packageRoot, 'skills');
	const names = (await readdir(source, { withFileTypes: true }))
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.toSorted((a, b) => a.localeCompare(b));
	const statuses: SkillStatus[] = [];
	for (const folder of skills.folders) {
		for (const name of names) {
			const shipped = await readFile(path.join(source, name, 'SKILL.md'), 'utf8');
			const relative = `${folder}/${name}/SKILL.md`;
			const target = path.join(context.rootDirectory, relative);
			const installed = existsSync(target) ? await readFile(target, 'utf8') : null;
			statuses.push({ relative, shipped, ...stateOf(installed, shipped) });
		}
	}

	return statuses;
}

const notes: Record<SkillState, string> = {
	current: 'up to date',
	edited: 'edited by hand; --force replaces it',
	missing: 'not installed',
	stale: 'out of date',
	unmanaged: 'not from @owvy/ship; --force replaces it',
};

/**
 * Installs the package's skills into each folder of `ship.skills.folders`.
 * Missing ones are always added; out-of-date ones are updated when `update`
 * is set; one edited by hand, or not from this package, only with `force`.
 */
export async function installSkills(
	context: Context,
	options: { readonly folders?: readonly string[]; readonly force: boolean; readonly update: boolean },
): Promise<void> {
	const version = await packageVersion(context);
	const statuses = await skillStatuses(context, options.folders);
	for (const { relative, shipped, state } of statuses) {
		const write =
			state === 'missing' ||
			(state === 'stale' && options.update) ||
			((state === 'edited' || state === 'unmanaged') && options.force);
		if (!write) {
			const note = state === 'current' ? '' : ` (${notes[state]})`;
			context.print(`  kept     ${relative}${note}`);
			continue;
		}

		const target = path.join(context.rootDirectory, relative);
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, stamped(shipped, version));
		context.print(`  ${state === 'missing' ? 'created' : 'updated'}  ${relative}`);
	}
}

/** `skills [--check] [--force]`: updates the agent skills, or with `--check` fails when any is missing or out of date. */
export async function skillsCommand(context: Context, commandArguments: readonly string[]): Promise<void> {
	if (!commandArguments.includes('--check')) {
		await installSkills(context, { force: commandArguments.includes('--force'), update: true });
		return;
	}

	const statuses = await skillStatuses(context);
	for (const { relative, state } of statuses) {
		context.print(`  ${relative}: ${notes[state]}`);
	}

	if (statuses.some(({ state }) => state === 'missing' || state === 'stale')) {
		throw new CommandError('Some agent skills are missing or out of date. Run npx owvy-ship skills.');
	}
}

/** A one-line warning when installed skills are older than this package, else null. */
export async function staleSkillsWarning(context: Context): Promise<string | null> {
	const stale = (await skillStatuses(context)).filter(({ state }) => state === 'stale');
	if (stale.length === 0) {
		return null;
	}

	const versions = [...new Set(stale.map(({ version }) => version ?? '?'))].join(', ');
	return `!! ${stale.length} agent skill${stale.length === 1 ? ' is' : 's are'} from @owvy/ship ${versions}, older than this ${await packageVersion(context)}. Run npx owvy-ship skills to update them.`;
}
