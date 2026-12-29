/**
 * Windows' rules for a name, applied to every name a write would create (spec § 9). Node writes
 * through `\\?\` paths, which let it create `CON`, `NUL`, `COM1` or a name ending in a dot or a
 * space, and Explorer then cannot open, rename or delete them. So each is refused, per file, and
 * the refusal names the rule; nothing is escaped or renamed. Applied on every platform, so the
 * Linux tests hold the same rules the shipped app does.
 */

/** Names Windows keeps for devices, with or without an extension (`con.txt` is CON too). */
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\.|$)/i;

const FORBIDDEN = /[<>:"|?*\\/]/;

const CONTROL = /[\u0000-\u001f]/;

/** Why Windows cannot keep `name`, or undefined for a name it can. */
export function windowsNameProblem(name: string): string | undefined {
    if (name === '' || name === '.' || name === '..') return 'A name cannot be empty, "." or "..".';
    if (CONTROL.test(name)) return `"${printable(name)}" holds a control character, which Windows does not allow in a name.`;
    const forbidden = FORBIDDEN.exec(name);
    if (forbidden) return `"${name}" holds ${forbidden[0]}, which Windows does not allow in a name.`;
    if (/[. ]$/.test(name)) return `"${name}" ends in a ${name.endsWith('.') ? 'dot' : 'space'}, which Windows does not allow.`;
    if (DEVICE.test(name)) return `"${name}" is a name Windows keeps for a device.`;
    if (name.length > 255) return `"${name.slice(0, 40)}…" is longer than the 255 characters Windows allows in a name.`;
    return undefined;
}

/** The first problem with any segment of a forward-slash id, or undefined. */
export function windowsPathProblem(relPath: string): string | undefined {
    for (const segment of relPath.split('/').filter(Boolean)) {
        const problem = windowsNameProblem(segment);
        if (problem) return problem;
    }
    return undefined;
}

function printable(name: string): string {
    return name.replace(/[\u0000-\u001f]/g, '�');
}
