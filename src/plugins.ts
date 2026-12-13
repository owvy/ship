/**
 * Built-in plugins for `envFrom` and `envTo` in `owvy.config.ts`. A plugin is a plain
 * object (`EnvSource` or `EnvTarget` from `@owvy/ship`), so writing one for
 * another password manager or host needs nothing from here.
 */
export { envFiles } from './plugins/env-files.js';
export { onePassword, type OnePasswordOptions } from './plugins/one-password.js';
export { vercel, type VercelOptions } from './plugins/vercel.js';
