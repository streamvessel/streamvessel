import { execFile } from 'child_process';

/** The names in one folder that Windows marks hidden or system, folded to lower case. */
export type HiddenNames = (folder: string) => Promise<ReadonlySet<string>>;

/** Runs a program and answers its standard output as bytes, whatever its exit code. */
export type RunBytes = (file: string, args: string[]) => Promise<Buffer>;

/** Longest a folder's attribute read may take before the listing goes on without it. */
const HIDDEN_READ_MS = 5_000;

/**
 * Node's `readdir` cannot see Windows' hidden and system attributes, so each folder listed asks
 * once, beside the listing: `dir /a:h` and `dir /a:s`, bare names, in one `cmd` (a few tens of
 * milliseconds, `electron-disk-windows.spec.ts` measures it). `/u` makes `cmd` write UTF-16, so
 * a name in any script comes back as it is on disk. What fails (no `cmd`, a folder it cannot
 * read, a timeout) answers no names: the folder is listed in full, only less tidy.
 *
 * The folder is main's, checked absolute (`disk-paths.ts`), and goes to `cmd` in double quotes,
 * where `&`, `|`, `<`, `>` and `^` are plain characters. `%` is not (an environment variable is
 * expanded even there), and `"` would end the quotes, so a path holding either is not asked
 * about. Delayed expansion is off (`/v:off`), so `!` is plain too, and `/d` skips AutoRun.
 */
export function windowsHiddenNames(runBytes: RunBytes): HiddenNames {
    return async folder => {
        if (!/^[A-Za-z]:\\/.test(folder) || /["%\r\n\0]/.test(folder)) return new Set();
        const quoted = `"${folder}"`;
        try {
            const out = await runBytes('cmd.exe',
                ['/d', '/u', '/v:off', '/c', `dir /a:h /b ${quoted} & dir /a:s /b ${quoted}`]);
            return namesOf(out);
        } catch {
            return new Set();
        }
    };
}

/** `dir /b`'s UTF-16 output, one name a line, as a set of lower-case names. */
export function namesOf(out: Buffer): ReadonlySet<string> {
    return new Set(out.toString('utf16le').replace(/^\uFEFF/, '').split(/\r?\n/)
        .map(line => line.trim()).filter(Boolean).map(name => name.toLowerCase()));
}

/**
 * `cmd` with its arguments as given: Node's own quoting is for programs that parse their command
 * line as the C runtime does, which `cmd` does not. `dir` exits 1 where it finds nothing, which
 * is an answer, not a failure: the output is kept whatever the exit code.
 */
export const runBytes: RunBytes = (file, args) => new Promise<Buffer>((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: HIDDEN_READ_MS, encoding: 'buffer', windowsVerbatimArguments: true },
        (error, stdout) => {
            if (error && typeof error.code !== 'number') reject(error);
            else resolve(stdout as Buffer);
        });
});

/** Whether a name is hidden the way every other system hides it: it starts with a dot. */
export function dotName(name: string): boolean {
    return name.startsWith('.');
}
