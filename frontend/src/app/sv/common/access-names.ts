/**
 * The one set of names for how much someone or something may do: people shared with, AI apps,
 * badges, warnings and the sign-in screen all say these words. The four file permissions
 * (List files, Open files, …) are the detail under a name, never a name of their own.
 *
 * READ, WRITE_ONLY, WRITE and FULL are the wire values of a share; READ, WRITE and FULL are also
 * a key's old tier.
 */
export const ACCESS_NAMES = {
    READ: 'Read only',
    WRITE_ONLY: 'Upload only',
    WRITE: 'Read and write',
    FULL: 'Full',
} as const satisfies Record<'READ' | 'WRITE_ONLY' | 'WRITE' | 'FULL', string>;

/** Adds new files without seeing, opening or replacing what is there. */
export const UPLOAD_ONLY_NAME = ACCESS_NAMES.WRITE_ONLY;

/** A key whose permissions match no name, chosen one by one. */
export const CUSTOM_ACCESS_NAME = 'Custom';

/** The name in a sentence: "read only access", "full access". */
export function accessPhrase(name: string): string {
    return `${name.toLowerCase()} access`;
}
