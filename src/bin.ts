#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { processContext } from './cli/context.js';
import { main } from './cli/main.js';

// Built to dist/bin.js, so the package root is one folder up.
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

process.exitCode = await main(process.argv.slice(2), processContext(process.cwd(), packageRoot));
