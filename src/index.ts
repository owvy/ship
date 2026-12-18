/**
 * What an app's `ship.config.ts` and a keys or host plugin use. The CLI
 * (`owvy-ship`) does the rest; its internals aren't part of the package.
 */
export {
	defineConfig,
	type Environment,
	type EnvironmentOptions,
	type ShipOptions,
	type StepCode,
	type StepContext,
	type StepOption,
	type StepValue,
} from './config/config.js';
export {
	type CheckedKey,
	groupedKeys,
	type GroupedSource,
	type KeyPlace,
	type KeyReference,
	type Keys,
	makeKeys,
} from './keys/keys.js';
export type {
	EnvTarget,
	EnvValue,
	EnvVariable,
	KeyOptions,
	KeySource,
	PluginContext,
	RemoteVariable,
} from './keys/plugin.js';
export type {
	DeployFailure,
	DeployOutcome,
	DeployReport,
	Release,
	Reporter,
	ReporterContext,
	Rollback,
	TokenSource,
} from './release/reporter.js';
