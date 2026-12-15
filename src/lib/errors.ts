/** Thrown for a failure whose message says everything; the CLI prints it and exits 1. */
export class CommandError extends Error {
	override readonly name = 'CommandError';
}
