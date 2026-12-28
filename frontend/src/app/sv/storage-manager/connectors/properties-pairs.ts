import { ObjectMetadata } from '../service/dto/ObjectMetadata';

/**
 * Read-only properties from label/value pairs, leaving out the absent ones. For a connector with
 * nothing a user can set, so the second list is always empty.
 */
export function readOnlyProperties(pairs: [string, unknown][]): ObjectMetadata {
    return {
        metadata: pairs
            .filter(([, value]) => value !== undefined && value !== null && value !== '')
            .map(([key, value]) => ({ key, value })),
        userMetadata: [],
    };
}
