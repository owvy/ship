import { isKeyReference, referenceSource, sharedPlaceOf } from '../keys/keys.js';
import { isSecretReference, secretPrefixes } from '../lib/secrets.js';
import { describeToken, type TokenSource } from '../release/reporter.js';

/**
 * `token` checked when the config loads: a secret reference, or a shared
 * key (one token serves every environment). Resolves to how messages name it.
 */
export function checkToken(token: TokenSource, plugin: string): string {
	if (isKeyReference(token)) {
		const source = referenceSource(token);
		const problem = source.problem();
		if (problem !== null) {
			throw new Error(`${plugin}: token ${source.name} ${problem}.`);
		}

		if (sharedPlaceOf(token) === null) {
			throw new Error(
				`${plugin}: token reads keys.${token.key}, which is not a shared key. One token serves every environment: list it in shared.keys.`,
			);
		}
	} else if (!isSecretReference(token)) {
		throw new Error(`${plugin}: token must start with ${secretPrefixes.join(', ')}, or be a shared key.`);
	}

	return describeToken(token);
}
