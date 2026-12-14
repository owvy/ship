/**
 * Built-in plugins for `keys` and `syncKeysTo` in `owvy.config.ts`. A keys
 * plugin builds a `KeySource` and returns `makeKeys(source)`; a target is a
 * plain `EnvTarget` object (both from `@owvy/ship`), so writing one for
 * another password manager or host needs nothing from here.
 */
export { envFileKeys, type EnvFilesOptions } from './plugins/env-files.js';
export { onePasswordKeys, type OnePasswordOptions } from './plugins/one-password.js';
export { vercel, type VercelOptions } from './plugins/vercel.js';
