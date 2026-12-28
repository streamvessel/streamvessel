import path from 'path';
import type { TrashOutcome } from '../../shared/disk';
import { binOf, GONE, notTaken, tooBig, TrashVerdict } from './recycle-bin';

/** What a native message box answers: the index of the button pressed. */
export type AskNatively = (options: {
    type: 'warning' | 'question';
    title: string;
    message: string;
    detail: string;
    buttons: string[];
    defaultId: number;
    cancelId: number;
}) => Promise<{ response: number }>;

/** What the shell work in main reaches: Electron's `shell`, a dialog, and the disk process. */
export interface DiskShellDeps {
    trashItem(file: string): Promise<void>;
    ask: AskNatively;
    openPath(file: string): Promise<string>;
    binCheck(paths: string[]): Promise<TrashVerdict[]>;
    /** Whether anything is at `file` still: one `lstat`, not the bin's check again. */
    exists(file: string): Promise<boolean>;
    remove(paths: string[]): Promise<(string | undefined)[]>;
    /** `process.platform`: what the bin is called, and what it does. */
    platform: string;
}

/** Names a dialog lists before it says how many more. */
const NAMED = 10;

/** A path's last name, by the rules of the system it is from. */
function nameOf(file: string, platform: string): string {
    return (platform === 'win32' ? path.win32 : path.posix).basename(file) || file;
}

export function namesFor(files: readonly string[], platform: string = process.platform): string {
    const names = files.slice(0, NAMED).map(file => nameOf(file, platform));
    const more = files.length - names.length;
    return names.join('\n') + (more > 0 ? `\n…and ${more} more` : '');
}

/**
 * Delete to the bin (spec § 6). The disk process checks each item against its volume's bin first
 * (`recycle-bin.ts`), since Windows deletes a file too big for the bin for good and calls it
 * trashed. What passes goes to `shell.trashItem`, which deletes nothing when it refuses. What is
 * refused, either way, and still there, is offered for a permanent delete in one native dialog
 * that names it; only that dialog's "Delete permanently" deletes anything for good, and each item
 * of it answers on its own.
 */
export async function trashOrAsk(files: readonly string[], deps: DiskShellDeps): Promise<TrashOutcome[]> {
    const verdicts = await deps.binCheck([...files]);
    const outcomes: TrashOutcome[] = new Array(files.length);
    const offered: number[] = [];
    for (let i = 0; i < files.length; i++) {
        const verdict = verdicts[i];
        if (!verdict?.trash) {
            const reason = verdict?.trash === false ? verdict.reason : tooBig(deps.platform);
            outcomes[i] = { outcome: 'kept', reason };
            // Only what is still there can be deleted for good: a file gone since is not asked about.
            if (reason !== GONE) offered.push(i);
            continue;
        }
        try {
            await deps.trashItem(files[i]);
            outcomes[i] = { outcome: 'trashed' };
        } catch {
            // A volume with no bin, a folder holding a file over the bin's maximum, a file another
            // program holds, or one gone since the check: trashItem deleted nothing (spike 2).
            const gone = !(await deps.exists(files[i]).catch(() => true));
            outcomes[i] = { outcome: 'kept', reason: gone ? GONE : notTaken(deps.platform) };
            if (!gone) offered.push(i);
        }
    }
    if (offered.length === 0) return outcomes;
    const named = offered.map(i => files[i]);
    const bin = binOf(deps.platform);
    const one = offered.length === 1;
    const { response } = await deps.ask({
        type: 'warning',
        title: 'Delete permanently?',
        message: one ? `Delete ${nameOf(named[0], deps.platform)} permanently?` : `Delete ${offered.length} items permanently?`,
        detail: one
            ? `It cannot go to ${bin}, so it cannot be restored.`
            : `They cannot go to ${bin}, so they cannot be restored.\n\n${namesFor(named, deps.platform)}`,
        buttons: ['Delete permanently', 'Keep'],
        defaultId: 1,
        cancelId: 1,
    });
    if (response !== 0) {
        for (const i of offered) outcomes[i] = { ...(outcomes[i] as { reason: string }), outcome: 'kept', declined: true };
        return outcomes;
    }
    const answers = await deps.remove(named);
    offered.forEach((i, at) => {
        const failed = answers[at];
        outcomes[i] = failed ? { outcome: 'kept', reason: failed } : { outcome: 'deleted' };
    });
    return outcomes;
}

/**
 * Kinds Open with the default app opens without asking: documents, pictures, sound and video,
 * which a default app shows rather than runs. Office's formats that can hold macros (the legacy
 * `doc`, `xls` and `ppt` among them), HTML, SVG and XML (a browser runs their script), scripts,
 * shortcuts, installers and anything unlisted ask first, in a native dialog.
 * (`DEFAULT_APP_EXTENSIONS` in `ipc/default-app.ts` is a stricter list for a download: it refuses rather than asks.)
 */
const PLAIN = new Set([
    'txt', 'md', 'log', 'csv', 'tsv', 'json', 'yaml', 'yml', 'rtf', 'pdf',
    'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp',
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'avif', 'ico',
    'mp3', 'wav', 'flac', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'wma',
    'mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'wmv', 'mpg', 'mpeg', 'ogv',
    'zip', '7z', 'rar', 'tar', 'gz',
]);

/** Whether `file` opens without a question: a folder, or a kind in `PLAIN`. */
export function opensWithoutAsking(file: string, isFolder: boolean): boolean {
    if (isFolder) return true;
    const ext = path.extname(file).slice(1).toLowerCase();
    return PLAIN.has(ext);
}

/**
 * Opens a file with its default program (`shell.openPath`). Anything that could run asks first:
 * a program opened by mistake runs as the user. Resolves false where the person said no.
 */
export async function openWithDefault(file: string, isFolder: boolean, deps: DiskShellDeps): Promise<boolean> {
    if (!opensWithoutAsking(file, isFolder)) {
        const { response } = await deps.ask({
            type: 'warning',
            title: 'Open this file?',
            message: `Open ${path.basename(file)}?`,
            detail: 'It may be a program or open one, and it would run with your permissions. Open it only if you trust where it came from.',
            buttons: ['Open', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
        });
        if (response !== 0) return false;
    }
    const failure = await deps.openPath(file);
    if (failure) throw Object.assign(new Error(failure), { code: 'EOPEN' });
    return true;
}
