#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { processContext } from './cli/context.js';
import { main } from './cli/main.js';
import { configFileName } from './config/schema.js';

// An app without "type": "module" in package.json makes Node warn on every
// run that ship.config.ts was parsed twice. The file is ours to load, so
// that one warning is left out; every other warning still shows.
const nodeWarnings = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (warning) => {
	const code = 'code' in warning ? warning.code : undefined;
	if (code === 'MODULE_TYPELESS_PACKAGE_JSON' && warning.message.includes(configFileName)) {
		return;
	}

	for (const listener of nodeWarnings) {
		listener(warning);
	}
});

// Built to dist/bin.js, so the package root is one folder up.
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// eslint-disable-next-line functional/immutable-data -- how a Node program sets its exit code
process.exitCode = await main(process.argv.slice(2), processContext(process.cwd(), packageRoot));
