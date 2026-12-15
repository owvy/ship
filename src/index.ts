/**
 * What an app's `ship.config.ts` and a keys or host plugin use. The CLI
 * (`owvy-ship`) does the rest; its internals aren't part of the package.
 */
export {
	defineConfig,
	type EnvironmentOptions,
	type ScreenshotSettings,
	type ShipOptions,
	type SlackSettings,
	type StepOption,
	type StepValue,
} from './config.js';
export {
	type CheckedKey,
	groupedKeys,
	type GroupedSource,
	type KeyPlace,
	type KeyReference,
	type Keys,
	makeKeys,
} from './env/keys.js';
export type {
	EnvTarget,
	EnvValue,
	EnvVariable,
	KeyOptions,
	KeySource,
	PluginContext,
	RemoteVariable,
} from './env/plugin.js';
