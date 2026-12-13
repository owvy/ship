/**
 * Built-in plugins for `ship.env` in `owvy.config.ts`. A plugin is a plain
 * object (`EnvSource` or `EnvTarget` from `@owvy/ship`), so writing one for
 * another password manager or host needs nothing from here.
 */
export { onePassword, type OnePasswordOptions } from './plugins/one-password.js';
export { vercel, type VercelOptions } from './plugins/vercel.js';
