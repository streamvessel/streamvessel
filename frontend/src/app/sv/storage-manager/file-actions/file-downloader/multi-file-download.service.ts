import { Injectable, NgZone, Optional } from '@angular/core';
import { ConfirmationService, ConfirmEventType, MessageService } from 'primeng/api';
import { catchError, concat, defer, EMPTY, expand, finalize, from, map, mergeAll, mergeMap, Observable, of, switchMap, throwError, toArray } from 'rxjs';
import { ExplorerItem } from '../../common/explorer-item';
import { ConnectionScope, storageRef } from '../../common/connection-scope';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { callInsideZone, insideZone } from '../../../../utils/zone';
import { AnalyticsService } from '../../../../service/analytics.service';
import { AppMessagesService, summarizeError } from '../../../../service/app-messages.service';
import { plural } from '../../common/plural';
import { formatBytes } from '../../common/format-bytes';
import { ActionOverlayService } from '../action-overlay.service';
import { FileDownloaderService } from './file-downloader.service';
import { DirectoryPicker, PICKER_NOTE } from './directory-picker';
import { DownloadsFolder } from '../../../../service/runtime/downloads-folder';
import { revokeIfObjectUrl } from '../../common/object-url';
import { wholeFileLink } from '../../common/whole-file-link';
import { BrowserReadBlocked, browserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';
import { CorsPauseAnswer, CorsPausePrompt } from '../../common/cors-remedy/cors-pause.component';
import { packagedApp } from '../../../../service/target';
import { localName } from './local-name';
import { writeStream } from './write-stream';

/** Above this many separate downloads the browser asks to allow them, so the user is asked first. */
export const SEPARATE_DOWNLOADS_UNASKED = 10;

/** Files written into a chosen folder at once: enough to hide latency, few enough to stay polite. */
const PARALLEL_SAVES = 3;

/** Folders listed at once while a folder download counts what it holds. */
const PARALLEL_LISTINGS = 4;

/** A save or a listing that finishes sooner says so once, not "Saving…" and "Saved" together. */
const NOTICE_DELAY_MS = 1000;

/** How many names a partial failure lists before it counts the rest. */
const NAMED_FAILURES = 3;

interface SaveFailure {
    name: string;
    error: unknown;
}

/** A file to save, and the folders below the chosen one it lands in: their names as listed. */
interface PlannedFile {
    item: ExplorerItem;
    dir: readonly string[];
}

/** What a download writes: every file, and every folder, the empty ones included. */
interface Plan {
    files: PlannedFile[];
    dirs: (readonly string[])[];
    /** What the result names when the selection held folders: `“photos”`, `2 items`. */
    what?: string;
}

/** A folder being written into, and the names already handed out in it. */
interface TargetDir {
    handle: FileSystemDirectoryHandle;
    taken: Set<string>;
}

/**
 * Download for a selection: the toolbar's Download and the item menu's Download entries all come
 * here, so they cannot differ.
 *
 * One file is one browser download, as ever. Several are saved into a folder the user picks
 * where the browser has the picker, which is one dialog however many files there are; elsewhere
 * each is its own download, and more than {@link SEPARATE_DOWNLOADS_UNASKED} are confirmed first,
 * because the browser will stop to ask about them anyway. A folder is saved with everything in
 * it, its subfolders recreated, and only where it can be: separate downloads would land every file
 * loose in one place.
 *
 * Where the app can write into the download folder by path (the extension, {@link DownloadsFolder}),
 * Save to Downloads comes first and the picker second: Chrome's picker refuses Downloads itself, so
 * it is the only way to land a selection there with its folders. Elsewhere the picker's dialog
 * says so before it opens.
 */
@Injectable()
export class MultiFileDownloadService {

    constructor(private downloader: FileDownloaderService,
                private storage: ConnectorRegistry,
                private picker: DirectoryPicker,
                private downloadsFolder: DownloadsFolder,
                private confirmation: ConfirmationService,
                private messages: MessageService,
                private overlay: ActionOverlayService,
                private appMessages: AppMessagesService,
                private analytics: AnalyticsService,
                private zone: NgZone,
                private deletions: FolderDeletions,
                @Optional() private corsPause?: CorsPausePrompt) {
    }

    /** Whether a folder in a selection is saved, or skipped: the menus ask, so they say what this does. */
    get savesFolders(): boolean {
        return this.picker.available || this.downloadsFolder.available;
    }

    download(scope: ConnectionScope, items: readonly ExplorerItem[]): void {
        const refusal = this.deletions.refusalFor(storageRef(scope), items.map(item => item.id));
        if (refusal) {
            this.appMessages.showInfo(refusal);
            return;
        }
        const files = items.filter(item => !item.isFolder);
        const folders = items.length - files.length;
        if (folders > 0 && this.savesFolders) {
            this.downloadTree(scope, items);
            return;
        }
        if (files.length === 0) {
            this.messages.add({ severity: 'warn', summary: 'Select at least one file to download.',
                detail: folders ? 'This browser cannot save a folder. Chrome and Edge can.' : undefined, life: 4000 });
            return;
        }
        if (folders > 0) {
            this.messages.add({ severity: 'info', summary: `${plural(folders, 'folder')} skipped`,
                detail: 'This browser cannot save a folder. Chrome and Edge can.', life: 4000 });
        }
        if (files.length === 1) {
            this.downloadEach(scope, files);
        } else if (this.savesFolders) {
            this.askForFolder(scope, files);
        } else if (files.length > SEPARATE_DOWNLOADS_UNASKED) {
            this.confirmSeparate(scope, files);
        } else {
            this.downloadEach(scope, files);
        }
    }

    private askForFolder(scope: ConnectionScope, files: ExplorerItem[]): void {
        const n = files.length;
        const plan: Plan = { files: files.map(item => ({ item, dir: [] })), dirs: [] };
        const header = `Download ${n} files`;
        if (this.downloadsFolder.available) {
            this.askDownloadsFirst(scope, plan, header, 'Save them in your Downloads folder, or choose another folder.');
            return;
        }
        this.ask({
            header,
            message: lines(
                `Choose a folder to save all ${n} files in, or put them in your browser's download folder.`,
                PICKER_NOTE,
                n > SEPARATE_DOWNLOADS_UNASKED
                    ? `For the download folder, the browser may ask you to allow ${n} downloads.` : ''),
            acceptLabel: 'Choose folder…',
            rejectLabel: 'Use download folder',
            // Called from the button's click, so the picker still has the gesture it needs.
            accept: () => void this.pickAndSave(scope, plan),
            reject: () => this.downloadEach(scope, files),
        });
    }

    /**
     * Save to Downloads, with the picker as the other choice. Both run from their button's click,
     * which is the gesture the permission prompt and the picker each need.
     */
    private askDownloadsFirst(scope: ConnectionScope, plan: Plan, header: string, ...message: string[]): void {
        this.ask({
            header,
            message: lines(...message),
            acceptLabel: 'Save to Downloads',
            accept: () => void this.saveToDownloads(scope, plan),
            rejectLabel: this.picker.available ? 'Choose folder…' : undefined,
            reject: () => void this.pickAndSave(scope, plan),
        });
    }

    /** Lists every folder in the selection to the bottom, then asks where the whole lot goes. */
    private downloadTree(scope: ConnectionScope, items: readonly ExplorerItem[]): void {
        const what = items.length === 1 ? `“${items[0].name}”` : plural(items.length, 'item');
        const listing = setTimeout(() => this.messages.add(
            { severity: 'info', summary: `Counting the files in ${what}…`, life: 3000 }), NOTICE_DELAY_MS);
        this.walk(scope, items).subscribe({
            next: plan => {
                clearTimeout(listing);
                this.askForTree(scope, { ...plan, what }, items.length === 1 ? 'it' : 'them');
            },
            error: error => {
                clearTimeout(listing);
                this.appMessages.showError(error, `${what} could not be listed`);
            },
        });
    }

    /**
     * Every file under the selection, with the folders it sits in, and every folder. One level per
     * request through `listItems`, which every connector answers and which keeps ids opaque.
     */
    private walk(scope: ConnectionScope, items: readonly ExplorerItem[]): Observable<Plan> {
        const connector = this.storage.for(scope);
        return from(items.map(item => ({ item, dir: item.isFolder ? [item.name] : [] }))).pipe(
            expand(entry => entry.item.isFolder
                ? connector.listItems(scope, entry.item.id).pipe(
                    mergeMap(listing => listing.rows
                        .filter(row => row.id !== entry.item.id)
                        .map(row => ({ item: row, dir: row.isFolder ? [...entry.dir, row.name] : entry.dir }))))
                : EMPTY,
            PARALLEL_LISTINGS),
            toArray(),
            map(entries => ({
                files: entries.filter(e => !e.item.isFolder),
                dirs: entries.filter(e => e.item.isFolder).map(e => e.dir),
            })),
        );
    }

    /** `them` is how the dialog refers to the selection: "it" for one folder, "them" for several. */
    private askForTree(scope: ConnectionScope, plan: Plan, them: 'it' | 'them'): void {
        const what = plan.what;
        const sizes = plan.files.map(f => f.item.size);
        const total = sizes.every(size => typeof size === 'number')
            ? `, ${formatBytes(sizes.reduce((sum, size) => sum + size, 0))}` : '';
        // The selected folders themselves are what the header names; the count is what they hold.
        const below = plan.dirs.filter(dir => dir.length > 1).length;
        const subfolders = below ? ` and ${plural(below, 'subfolder')}` : '';
        const counts = plan.files.length === 0
            ? 'No files, only folders.' : `${plural(plan.files.length, 'file')}${subfolders}${total}.`;
        // The header is text; the message is HTML, so no name goes in it.
        const header = `Download ${what}`;
        // A download makes no empty folder, so a tree of them needs the picker.
        if (this.downloadsFolder.available && plan.files.length > 0) {
            // A download makes no folder of its own: only one a file lands in.
            const empty = emptyDirs(plan).length;
            this.askDownloadsFirst(scope, plan, header, counts,
                `Save ${them} in your Downloads folder, subfolders kept, or choose another folder.`,
                empty ? `Empty folders are left out there (${empty}); choosing a folder keeps them.` : '');
            return;
        }
        if (!this.picker.available) {
            this.messages.add({ severity: 'info', summary: `Nothing to download: ${what} holds no files.`, life: 4000 });
            return;
        }
        this.ask({
            header,
            // A tree of empty folders is still a tree: it is made, not refused.
            message: lines(counts, plan.files.length
                ? 'Choose a folder to save them in. Subfolders are kept.' : 'Choose a folder to make them in.', PICKER_NOTE),
            acceptLabel: 'Choose folder…',
            accept: () => void this.pickAndSave(scope, plan),
        });
    }

    private confirmSeparate(scope: ConnectionScope, files: ExplorerItem[]): void {
        const n = files.length;
        this.ask({
            header: `Download ${n} files separately?`,
            message: lines(
                `This browser starts ${n} separate downloads, and may ask you to allow them.`,
                'Chrome and Edge can save a selection into one folder instead.'),
            acceptLabel: `Download ${n} files`,
            rejectLabel: 'Cancel',
            accept: () => this.downloadEach(scope, files),
        });
    }

    /**
     * A confirm whose `reject` runs only for its button, never for Escape or the close icon. No
     * `rejectLabel`, no second button: the close icon and Escape are how to say no.
     */
    private ask(options: { header: string; message: string; acceptLabel: string; rejectLabel?: string;
                           accept: () => void; reject?: () => void }): void {
        this.overlay.markOpen();
        this.confirmation.confirm({
            header: options.header,
            message: options.message,
            icon: 'sv-icon sv-icon-download',
            acceptLabel: options.acceptLabel,
            rejectLabel: options.rejectLabel,
            rejectVisible: !!options.rejectLabel,
            acceptIcon: 'none',
            rejectIcon: 'none',
            rejectButtonStyleClass: 'p-button-text',
            accept: () => {
                this.overlay.markClosed();
                options.accept();
            },
            reject: (type: ConfirmEventType) => {
                this.overlay.markClosed();
                if (type === ConfirmEventType.REJECT) { options.reject?.(); }
            },
        });
    }

    private downloadEach(scope: ConnectionScope, files: readonly ExplorerItem[]): void {
        for (const file of files) {
            this.downloader.download({ storageDescriptor: scope, key: file.id, name: file.name });
        }
    }

    /**
     * Each file through `chrome.downloads`. A signed link (`streamingUrl`) streams to disk without
     * passing through the page; where there is none (inside an archive, GitHub, WebDAV), `mediaUrl`'s
     * in-memory one is released once its file is on disk.
     */
    private async saveToDownloads(scope: ConnectionScope, plan: Plan): Promise<void> {
        // Asked before anything else is awaited, while the click's gesture lasts. Chrome rejects
        // the request outright when it judges the gesture gone: said, as a refusal is.
        let granted: boolean;
        try {
            granted = await this.downloadsFolder.prepare();
        } catch (error) {
            this.appMessages.showError(error, 'Saving to Downloads could not start');
            return;
        }
        if (!granted) {
            this.messages.add({ severity: 'warn', summary: 'Saving to Downloads needs permission to manage downloads.',
                detail: 'Allow it when Chrome asks, or choose a folder instead.', life: 6000 });
            return;
        }
        const folderOf = localFolders(plan);
        this.saveAll(scope, plan, 'Downloads', ({ item, dir }) => wholeFileLink(this.storage.for(scope), scope, item.id).pipe(
            // Started inside, which predates the interceptors entering the zone for a 401: harmless, one pass.
            callInsideZone(this.zone),
            switchMap(link => this.outside(defer(() => this.downloadsFolder.save(link, [...folderOf(dir), localName(item.name)].join('/'))).pipe(
                finalize(() => revokeIfObjectUrl(link))))),
        ));
    }

    private async pickAndSave(scope: ConnectionScope, plan: Plan): Promise<void> {
        let folder: FileSystemDirectoryHandle;
        try {
            folder = await this.picker.pick();
        } catch (error) {
            if ((error as DOMException)?.name !== 'AbortError') {
                this.appMessages.showError(error, 'The folder could not be opened');
            }
            return;
        }
        const dirFor = targetDirs(folder);
        // A folder is made when its first file needs it. One with no file below it is made on its
        // own, in the same capped stream; a failure there shows on no file, so it is not reported.
        const where = `“${folder.name}”`;
        // Into the folder already picked, so the fix needs no second picker.
        const pause = this.corsPause && !packagedApp() && this.storage.for(scope).diagnoseBrowserRead && ((failure: BrowserReadBlocked) =>
            this.corsPause!.ask({ failure, doing: `Saving ${plural(plan.files.length, 'file')} to ${where}` }));
        this.saveAll(scope, plan, where,
            ({ item, dir }) => this.saveOne(scope, item, () => dirFor(dir)),
            emptyDirs(plan).map(dir => this.outside(defer(() => dirFor(dir)))),
            pause);
    }

    /**
     * What both destinations share: a "Saving…" notice only if it takes a while, three at a time,
     * one report. `saveFile` is the destination's one file; `extra` is work that shows on no file
     * (the empty folders), whose failure is not reported. Each file's work runs outside the zone,
     * and the batch re-enters once, after `toArray`.
     *
     * With `pause`, the first file is saved alone, and a refused read of it asks before the rest:
     * the CORS rule is per bucket, so every file would fail the same way.
     */
    private saveAll(scope: ConnectionScope, plan: Plan, where: string, saveFile: (file: PlannedFile) => Observable<unknown>,
                    extra: Observable<unknown>[] = [],
                    pause?: (failure: BrowserReadBlocked) => Promise<CorsPauseAnswer>): void {
        const n = plan.files.length;
        const saving = setTimeout(() => this.messages.add(
            { severity: 'info', summary: `Saving ${plural(n, 'file')} to ${where}…`, life: 3000 }), NOTICE_DELAY_MS);
        let cancelled = false;
        const paused = (file: PlannedFile): Observable<unknown> => saveFile(file).pipe(catchError(error => {
            const failure = browserReadBlocked(error);
            if (!failure) { return throwError(() => error); }
            clearTimeout(saving);
            return from(pause(failure)).pipe(switchMap(answer => {
                cancelled = answer === 'cancel';
                return cancelled ? EMPTY : saveFile(file);
            }));
        }));
        const task = (file: PlannedFile, save: (file: PlannedFile) => Observable<unknown>) => save(file).pipe(
            map((): SaveFailure | null => {
                this.analytics.trackFileDownload(scope.connector);
                return null;
            }),
            // A tree's files share names across folders: say which `a.jpg` it was.
            catchError(error => of({ name: [...file.dir, file.item.name].join('/'), error })));
        const alone = pause ? plan.files.slice(0, 1) : [];
        const rest: Observable<SaveFailure | null>[] = [
            ...plan.files.slice(alone.length).map(file => task(file, saveFile)),
            ...extra.map(work => work.pipe(map(() => null), catchError(() => of(null)))),
        ];
        concat(...alone.map(file => task(file, paused)),
            defer(() => cancelled ? EMPTY : from(rest).pipe(mergeAll(PARALLEL_SAVES)))).pipe(
            toArray(),
            insideZone(this.zone),
        ).subscribe(results => {
            clearTimeout(saving);
            if (!cancelled) { this.report(n, where, results.filter(Boolean), plan.what); }
        });
    }

    /**
     * Subscribes outside the zone and leaves the result there. Not `outsideZone`, which would hand
     * each file's completion back in: one change detection pass per file, where the batch re-enters
     * once.
     */
    private outside<T>(source: Observable<T>): Observable<T> {
        return new Observable<T>(subscriber => this.zone.runOutsideAngular(() => source.subscribe(subscriber)));
    }

    private saveOne(scope: ConnectionScope, file: ExplorerItem, target: () => Promise<TargetDir>): Observable<void> {
        return defer(() => this.storage.for(scope).downloadStream(scope, file.id)).pipe(
            // On web this asks the backend for a link, and a 401 there sends the user to sign in,
            // which is drawn only from inside the zone.
            callInsideZone(this.zone),
            // The write is a task per network chunk, and inside the zone each is a change detection pass.
            switchMap(stream => this.outside(defer(() => writeIntoTarget(target, file.name, stream)))),
        );
    }

    /**
     * `where` is said as is: a folder the user picked comes quoted, Downloads plain. `what` names a
     * selection with folders in it, which landed as folders, not as loose files.
     */
    private report(n: number, where: string, failures: SaveFailure[], what?: string): void {
        const saved = !what ? plural(n, 'file') : n ? `${what} (${plural(n, 'file')})` : what;
        if (failures.length === 0) {
            this.messages.add({ severity: 'success', summary: `Saved ${saved} to ${where}`, life: 5000 });
            return;
        }
        const names = failures.slice(0, NAMED_FAILURES).map(f => f.name).join(', ');
        const more = failures.length > NAMED_FAILURES ? ` and ${failures.length - NAMED_FAILURES} more` : '';
        this.messages.add({
            severity: 'error',
            summary: `Saved ${n - failures.length} of ${plural(n, 'file')} to ${where}`,
            detail: `Not saved: ${names}${more}. ${summarizeError(failures[0].error, 'Download failed')}`,
            sticky: true,
        });
    }
}

/**
 * The folder a path below `root` names, made on first asking and the same one after: two files in
 * one remote folder land in one local folder. Each is named as a file would be, so an existing
 * folder of that name is left alone and the new one numbered, and `Docs/` beside `docs/` stay two.
 */
function targetDirs(root: FileSystemDirectoryHandle): (dir: readonly string[]) => Promise<TargetDir> {
    const made = new Map<string, Promise<TargetDir>>([['', Promise.resolve({ handle: root, taken: new Set<string>() })]]);
    const dirFor = (dir: readonly string[]): Promise<TargetDir> => {
        const key = dirKey(dir);
        if (!made.has(key)) {
            made.set(key, dirFor(dir.slice(0, -1)).then(async parent => {
                const name = await freeName(parent.handle, localName(dir[dir.length - 1]), parent.taken, numberedFolder);
                return { handle: await parent.handle.getDirectoryHandle(name, { create: true }), taken: new Set<string>() };
            }));
        }
        return made.get(key);
    };
    return dirFor;
}

/** Waits for the folder, then writes; a folder that could not be made leaves the body unread. */
async function writeIntoTarget(target: () => Promise<TargetDir>, name: string, stream: ReadableStream): Promise<void> {
    let dir: TargetDir;
    try {
        dir = await target();
    } catch (error) {
        void stream.cancel().catch(() => undefined);
        throw error;
    }
    await writeInto(dir.handle, name, stream, dir.taken);
}

/**
 * Writes one file into the folder under a name nothing else holds. The entry exists from the
 * moment its handle is made, so a write that fails, mid-stream or before it starts, removes it
 * again: no empty file is left to push a retry onto a numbered name.
 */
async function writeInto(folder: FileSystemDirectoryHandle, name: string, stream: ReadableStream,
                         taken: Set<string>): Promise<void> {
    let saved: string | undefined;
    try {
        await writeStream(async () => {
            saved = await freeName(folder, localName(name), taken);
            return folder.getFileHandle(saved, { create: true });
        }, stream);
    } catch (error) {
        // freeName handed out a name the folder did not hold, so this removes only our own entry.
        if (saved !== undefined) { await folder.removeEntry(saved).catch(() => undefined); }
        throw error;
    }
}

/**
 * The name a browser download would get: `a.txt`, then `a (1).txt`, `a (2).txt`, … past every
 * name in the folder or already handed out in this batch. A name is claimed before the folder is
 * asked, so two writes running at once never pick the same one, and claimed as Windows and macOS
 * compare names, case- and normalisation-blind, or `report.txt` and `REPORT.txt` would both be
 * free there and land in one file.
 */
async function freeName(folder: FileSystemDirectoryHandle, name: string, taken: Set<string>,
                        number: (name: string, n: number) => string = numbered): Promise<string> {
    for (let n = 0; ; n++) {
        const candidate = number(name, n);
        const claim = candidate.normalize('NFC').toLowerCase();
        if (taken.has(claim)) { continue; }
        taken.add(claim);
        if (!(await holds(folder, candidate))) { return candidate; }
    }
}

/** A folder has no extension to keep: `v1.2` is followed by `v1.2 (1)`, not `v1 (1).2`. */
export function numberedFolder(name: string, n: number): string {
    return n === 0 ? name : `${name} (${n})`;
}

/**
 * Each folder's local path, its name made safe and kept apart from its siblings' as Windows and
 * macOS compare names: `a:b/` and `a?b/`, or `Docs/` and `docs/`, would otherwise land in one
 * folder, which the browser's own numbering (file names only) cannot undo. The picker's path does
 * the same against the disk, in `targetDirs`.
 */
function localFolders(plan: Plan): (dir: readonly string[]) => readonly string[] {
    const local = new Map<string, readonly string[]>([['', []]]);
    const taken = new Map<string, Set<string>>();
    for (const dir of [...plan.dirs].sort((a, b) => a.length - b.length)) {
        const parent = local.get(dirKey(dir.slice(0, -1))) ?? [];
        const siblings = taken.get(dirKey(parent)) ?? new Set<string>();
        taken.set(dirKey(parent), siblings);
        const base = localName(dir[dir.length - 1]);
        let name = base;
        for (let n = 1; siblings.has(name.normalize('NFC').toLowerCase()); n++) { name = numberedFolder(base, n); }
        siblings.add(name.normalize('NFC').toLowerCase());
        local.set(dirKey(dir), [...parent, name]);
    }
    return dir => local.get(dirKey(dir)) ?? dir.map(localName);
}

/** The folders no file lands in, which only the picker's path makes. */
function emptyDirs(plan: Plan): (readonly string[])[] {
    const filled = new Set(plan.files.flatMap(({ dir }) => dir.map((_, i) => dirKey(dir.slice(0, i + 1)))));
    return plan.dirs.filter(dir => !filled.has(dirKey(dir)));
}

/** The remote names have not been through localName, so one may hold a '/'. */
function dirKey(dir: readonly string[]): string {
    return dir.map(name => encodeURIComponent(name)).join('/');
}

export function numbered(name: string, n: number): string {
    if (n === 0) { return name; }
    const dot = name.lastIndexOf('.');
    return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

/** Whether the folder has a file or folder of that name. Any other failure (a name the system
 *  refuses) is thrown, or the search for a free name would never end. */
async function holds(folder: FileSystemDirectoryHandle, name: string): Promise<boolean> {
    try {
        await folder.getFileHandle(name);
        return true;
    } catch (error) {
        switch ((error as DOMException)?.name) {
            case 'NotFoundError': return false;
            case 'TypeMismatchError': return true;
            default: throw error;
        }
    }
}

/** The confirm sizes itself to its message, so each sentence gets a line of its own. PrimeNG
 *  renders the message as HTML: only counts and fixed text go in, never a file name. */
function lines(...sentences: string[]): string {
    return sentences.filter(Boolean).join('<br>');
}
