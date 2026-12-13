import { existsSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { ShipConfig } from '../config.js';
import type { Browser } from './browser.js';

import { mediaDirectory, mediaProblems, releaseNoteName } from '../media.js';
import { isViewportName, screenshotFileName, screenshotUrl, viewports } from '../screenshot.js';
import { parseArguments } from './arguments.js';
import { CommandError, type Context } from './context.js';

const usageText =
	'Usage: owvy-ship screenshot <pr-number> <path> [--size desktop|tablet|phone] [--host <name>] [--name <file.png>] [--locale <tag>] [--full-page]';

interface Shot {
	readonly fullPage: boolean;
	readonly locale: string;
	readonly url: string;
	readonly viewport: { height: number; width: number };
}

function baseUrl(config: ShipConfig, host: string | undefined): string {
	if (host === undefined) {
		return config.screenshots.baseUrl;
	}

	const url = config.screenshots.hosts[host];
	if (url === undefined) {
		const known = Object.keys(config.screenshots.hosts);
		throw new CommandError(
			known.length === 0
				? `No hosts in owvy.config.ts. Add ship.screenshots.hosts, such as { ${host}: 'http://${host}.localhost:3000' }.`
				: `Unknown host "${host}". Use ${known.join(' or ')}.`,
		);
	}

	return url;
}

async function take(browser: Browser, config: ShipConfig, shot: Shot, scale: number): Promise<Uint8Array> {
	const page = await browser.newPage({ deviceScaleFactor: scale, locale: shot.locale, viewport: shot.viewport });
	const response = await page.goto(shot.url, { timeout: 240_000, waitUntil: 'networkidle' });
	if (response?.ok() !== true) {
		throw new CommandError(
			`${shot.url} answered ${response === null ? 'nothing' : String(response.status())}. Is the app running?`,
		);
	}

	const { loadingSelector } = config.screenshots;
	if (loadingSelector !== null) {
		try {
			await page.locator(loadingSelector).first().waitFor({ state: 'detached', timeout: 120_000 });
		} catch {
			throw new CommandError(`${shot.url} still shows ${loadingSelector} after 2 minutes.`);
		}
	}

	return page.screenshot({ fullPage: shot.fullPage });
}

async function checkRoom(directory: string, name: string, config: ShipConfig): Promise<void> {
	const existing = existsSync(directory)
		? (await readdir(directory)).filter((file) => !file.startsWith('.') && file !== releaseNoteName && file !== name)
		: [];
	if (existing.length >= config.media.maxFiles) {
		throw new CommandError(
			`${directory} already has ${existing.length} pictures (${existing.join(', ')}); keep at most ${config.media.maxFiles}. Delete one or pass --name to replace it.`,
		);
	}
}

/**
 * `screenshot <pr> <path> [...]`: opens a page of the app running locally
 * and saves it as release media for the pull request. Retakes at normal
 * pixel density when the sharp shot is over the size limit.
 */
export async function screenshot(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional, values } = parseArguments(commandArguments, ['--size', '--host', '--name', '--locale']);
	const [pullNumber, pagePath] = positional;
	const size = values.get('--size') ?? 'desktop';
	if (pullNumber === undefined || pagePath === undefined || !/^\d+$/.test(pullNumber) || !isViewportName(size)) {
		throw new CommandError(usageText);
	}

	const config = await context.loadConfig();
	const name = values.get('--name') ?? screenshotFileName(pagePath, size);
	if (!name.endsWith('.png')) {
		throw new CommandError('--name must end in .png.');
	}

	const relativeDirectory = mediaDirectory(config.changelog.directory, pullNumber);
	await checkRoom(path.join(context.rootDirectory, relativeDirectory), name, config);
	const shot = {
		fullPage: flags.has('--full-page'),
		locale: values.get('--locale') ?? 'en',
		url: screenshotUrl(baseUrl(config, values.get('--host')), pagePath),
		viewport: viewports[size],
	};
	const browser = await context.launchBrowser(context.rootDirectory, config.screenshots.chromiumPath);
	let bytes: Uint8Array;
	try {
		bytes = await take(browser, config, shot, 2);
		if (bytes.byteLength > config.media.maxImageBytes) {
			bytes = await take(browser, config, shot, 1);
		}
	} finally {
		await browser.close();
	}

	const relative = `${relativeDirectory}/${name}`;
	await mkdir(path.join(context.rootDirectory, relativeDirectory), { recursive: true });
	await writeFile(path.join(context.rootDirectory, relative), bytes);
	const problems = mediaProblems([{ name, size: bytes.byteLength }], config.media);
	if (problems.length > 0) {
		throw new CommandError(
			`Saved ${relative}, but it can't be posted: ${problems.join(' ')} Try a smaller part of the page or a smaller --size.`,
		);
	}

	context.print(`Saved ${relative} (${shot.url}). Look at it before you commit it.`);
}
