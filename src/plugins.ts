/**
 * Built-in plugins for `ship.config.ts`: for `keys`, `syncKeysTo` and
 * deploy steps. A keys plugin builds a `KeySource` and returns
 * `makeKeys(source)`; a target is a plain `EnvTarget` object; a step is a
 * command or code (`StepOption`, all from `@owvy/ship`), so writing one for
 * another password manager, host or tool needs nothing from here.
 */
export { onBranch, type OnBranchOptions } from './plugins/on-branch.js';
export { onePasswordKeys, type OnePasswordOptions } from './plugins/one-password.js';
export { prismaMigrations, type PrismaOptions, type PrismaSteps } from './plugins/prisma.js';
export { vercel, type VercelOptions } from './plugins/vercel.js';
