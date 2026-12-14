import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { launchChromium } from './browser.js';

describe('launchChromium', () => {
	const root = { path: '' };

	beforeEach(() => {
		root.path = mkdtempSync(path.join(tmpdir(), 'owvy-ship-browser-'));
		writeFileSync(path.join(root.path, 'package.json'), '{}');
	});

	afterEach(() => {
		rmSync(root.path, { force: true, recursive: true });
	});

	function fakePlaywright(name: string, source: string): void {
		const directory = path.join(root.path, 'node_modules', name);
		mkdirSync(directory, { recursive: true });
		writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ main: 'index.cjs', name }));
		writeFileSync(path.join(directory, 'index.cjs'), source);
	}

	it("launches the app's own Playwright, with the Chromium path when given", async () => {
		fakePlaywright('playwright', 'exports.chromium = { launch: async (options) => ({ options }) };');
		await expect(launchChromium(root.path, '/opt/chromium')).resolves.toStrictEqual({
			options: { executablePath: '/opt/chromium' },
		});
		await expect(launchChromium(root.path, null)).resolves.toStrictEqual({ options: {} });
	});

	it('falls back to @playwright/test', async () => {
		fakePlaywright('playwright', 'module.exports = {};');
		fakePlaywright('@playwright/test', 'module.exports = { chromium: { launch: async () => "test runner" } };');
		await expect(launchChromium(root.path, null)).resolves.toBe('test runner');
	});
});
