// The few Playwright calls `owvy-ship screenshot` makes. Playwright is an
// optional peer dependency: apps that take screenshots already have it for
// their end-to-end tests.

import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** A page, as far as a screenshot needs it. */
interface BrowserPage {
	readonly goto: (
		url: string,
		options: { timeout: number; waitUntil: 'networkidle' },
	) => Promise<{ readonly ok: () => boolean; readonly status: () => number } | null>;
	readonly locator: (selector: string) => {
		readonly first: () => { readonly waitFor: (options: { state: 'detached'; timeout: number }) => Promise<void> };
	};
	readonly screenshot: (options: { fullPage: boolean }) => Promise<Uint8Array>;
}

/** A running browser. */
export interface Browser {
	readonly close: () => Promise<void>;
	readonly newPage: (options: {
		deviceScaleFactor: number;
		locale: string;
		viewport: { height: number; width: number };
	}) => Promise<BrowserPage>;
}

/** Starts Chromium with the app's Playwright, from `executablePath` when given. */
export type LaunchBrowser = (rootDirectory: string, executablePath: string | null) => Promise<Browser>;

interface Playwright {
	readonly chromium: { readonly launch: (options: { executablePath?: string }) => Promise<Browser> };
}

const isPlaywright = (value: unknown): value is Playwright =>
	typeof value === 'object' &&
	value !== null &&
	'chromium' in value &&
	typeof value.chromium === 'object' &&
	value.chromium !== null &&
	'launch' in value.chromium &&
	typeof value.chromium.launch === 'function';

/** `name` as the app at `rootDirectory` resolves it, else as this package does. */
function resolveFrom(rootDirectory: string, name: string): string {
	try {
		return pathToFileURL(createRequire(path.join(rootDirectory, 'package.json')).resolve(name)).href;
	} catch {
		return name;
	}
}

async function importPlaywright(rootDirectory: string): Promise<Playwright> {
	for (const name of ['playwright', '@playwright/test']) {
		try {
			const loaded: unknown = await import(resolveFrom(rootDirectory, name));
			// Playwright is CommonJS: its exports may sit on `default` too.
			const exported = typeof loaded === 'object' && loaded !== null && 'default' in loaded ? loaded.default : null;
			if (isPlaywright(loaded)) {
				return loaded;
			}

			if (isPlaywright(exported)) {
				return exported;
			}
		} catch {
			// Not installed under this name; try the next.
		}
	}

	throw new Error(
		'Screenshots need Playwright: npm install --save-dev playwright (or @playwright/test), then npx playwright install chromium.',
	);
}

/** Chromium through the app's own Playwright. */
export const launchChromium: LaunchBrowser = async (rootDirectory, executablePath) => {
	const playwright = await importPlaywright(rootDirectory);
	return playwright.chromium.launch(executablePath === null ? {} : { executablePath });
};
