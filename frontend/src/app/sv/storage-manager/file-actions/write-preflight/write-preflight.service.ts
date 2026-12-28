import { Injectable, Optional } from '@angular/core';
import { catchError, defaultIfEmpty, defer, filter, forkJoin, from, map, mergeMap, Observable, of, switchMap, takeLast, toArray } from 'rxjs';
import { ConnectionScope, toRelativeKey } from '../../common/connection-scope';
import { ExplorerItem, folderPath, parentOf } from '../../common/explorer-item';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { absoluteDestinationPrefix, folderObjectDestination } from '../file-copy-move/destination-prefix';
import { baseName } from '../../common/file-types';
import { scopeRootLabel } from '../../component/file-explorer/explorer-mappers';
import { BucketVersioningStore } from '../../service/bucket-versioning-store.service';
import { ConflictPromptService } from './conflict-prompt.service';
import { keepBothName } from './keep-both-name';
import { Conflict, ConflictChoice, WRITE_EVERYTHING, WritePlan } from './write-plan';
import { NameFold, nameFoldOf, nameSet } from '../../common/name-fold';

/** What one listing of the destination folder said: its files and its folders, by name. */
interface TopLevel {
    files: Set<string>;
    folders: Set<string>;
    /** How the destination compares names; absent, as they are. */
    fold?: NameFold;
}


/**
 * The check that runs before a batch writes anything: list the destination once, find the
 * files the batch would write over, ask the user once, and hand back a plan. Upload, paste, a
 * drag from the explorer, a move to the other pane and an import go through here, so the prompt
 * is the same wherever it starts. Rename refuses a taken name itself, and Send to Drive
 * cannot replace: Drive makes a second file of the same name.
 *
 * A folder that exists on both sides is merged, never a conflict: only files count. Finding the
 * files inside a merged folder takes a listing of that folder on each side, which is the only
 * time this lists more than the one level it writes into.
 *
 * The check is advisory. A file that appears between the listing and the write is still
 * replaced, and a destination this cannot list (a Drive folder, which the app may create in but
 * not read; an upload-only IAM policy) is written as it always was, without a prompt.
 */
@Injectable()
export class WritePreflightService {

    constructor(private storage: ConnectorRegistry,
                private prompt: ConflictPromptService,
                @Optional() private versioning?: BucketVersioningStore) {
    }

    /**
     * The plan for writing `keys` (absolute) into `folderId`, or null if the user cancelled, in
     * which case nothing may be written. Emits once. Synchronous when the listing is and nothing
     * conflicts, so a batch with nothing to ask acquires no tick it did not have.
     */
    planUpload(scope: ConnectionScope, folderId: string, keys: readonly string[]): Observable<WritePlan | null> {
        const folder = absoluteDestinationPrefix(folderId);
        return this.listTop(scope, folder).pipe(
            switchMap(top => top ? this.resolve(scope, folder, top, keys, true) : of(WRITE_EVERYTHING)));
    }

    /**
     * The plan for copying or moving `items` from `source` into `folderId` on `destination`, or
     * null if the user cancelled. Keys are the ones FileCopyMoveService will write, so the plan it
     * is handed matches them one for one.
     */
    planTransfer(source: ConnectionScope, destination: ConnectionScope, folderId: string,
                 items: readonly ExplorerItem[]): Observable<WritePlan | null> {
        const folder = absoluteDestinationPrefix(folderId);
        return this.listTop(destination, folder).pipe(switchMap(top => {
            if (!top) {
                return of(WRITE_EVERYTHING);
            }
            // A folder lands under its own name, so its contents need reading only when the
            // destination has a folder of that name. A root has no name and lands loose, so its
            // contents are always read.
            const read = (item: ExplorerItem) => !folderPath(item) || !item.name || top.folders.has(item.name);
            const itemNames = duplicateNames(items, top);
            const nameOf = (item: ExplorerItem) => itemNames.get(item.id) ?? item.name;
            const keyLists = items.map(item => !item.isFolder
                ? of([folder + nameOf(item)])
                : read(item)
                    ? this.drain(source, item.id).pipe(map(keys => keys.map(key => folderObjectDestination(folder, item, item.name, key))))
                    : of([] as string[]));
            // Every file the batch writes is counted only when every folder in it was read.
            const counted = items.every(item => !item.isFolder || read(item));
            return all(keyLists).pipe(
                switchMap(lists => this.resolve(destination, folder, top, lists.flat(), counted)),
                map(plan => plan && { ...plan, existing: nameSet(top.fold, [...top.files, ...top.folders]),
                                      ...(itemNames.size ? { itemNames } : {}) }));
        }));
    }

    /** `counted`: `keys` is every file the batch writes, so the prompt may say "N of M". */
    private resolve(scope: ConnectionScope, folder: string, top: TopLevel,
                    keys: readonly string[], counted: boolean): Observable<WritePlan | null> {
        const merged = [...new Set(keys
            .map(key => key.slice(folder.length))
            .filter(relative => relative.includes('/'))
            .map(relative => relative.slice(0, relative.indexOf('/')))
            .filter(name => top.folders.has(name)))];
        return all(merged.map(name => this.drain(scope, `${folder}${name}/`))).pipe(
            switchMap(insides => {
                const inside = nameSet(top.fold, insides.flat());
                const taken = takenNames(folder, [...top.files, ...top.folders], [...keys, ...inside], top.fold);
                const conflicts: Conflict[] = keys
                    .filter(key => top.files.has(key.slice(folder.length)) || inside.has(key))
                    .map(key => ({
                        key,
                        displayName: key.slice(folder.length),
                        // The name buildPlan gives the first copy in its folder; later ones may count on.
                        copyName: (parentOf(key) + keepBothName(baseName(key), taken.get(parentOf(key)))).slice(folder.length),
                    }));
                if (conflicts.length === 0) {
                    return of(WRITE_EVERYTHING);
                }
                return from(this.prompt.ask({
                    conflicts,
                    total: counted ? keys.length : null,
                    destination: destinationLabel(scope, folder),
                    // Only what is already known: asking the storage would hold up the question.
                    keepsVersions: this.versioning?.cached(scope) === 'ON',
                })).pipe(map(choices => choices ? buildPlan(conflicts, choices, taken) : null));
            }));
    }

    /** One level, emitted once. Null when the destination cannot be listed: nothing is checked. */
    private listTop(scope: ConnectionScope, folder: string): Observable<TopLevel | null> {
        return defer(() => {
            const connector = this.storage.for(scope);
            const fold = nameFoldOf(connector.capabilities());
            return connector.listItems(scope, folder).pipe(map(listing => ({ listing, fold })));
        }).pipe(
            takeLast(1),
            map(({ listing: { rows }, fold }) => {
                const top: TopLevel = { files: nameSet(fold), folders: nameSet(fold), ...(fold ? { fold } : {}) };
                for (const row of rows) {
                    (row.isFolder ? top.folders : top.files).add(row.name);
                }
                return top;
            }),
            defaultIfEmpty(null),
            catchError(() => of(null)),
        );
    }

    /**
     * Every object key under a folder, at any depth. `listPaged` is self-draining: one
     * subscription emits page 1..N, so every page is collected here and nothing like `take(1)`
     * may stand in for it -- that sees the whole folder on web and its first page elsewhere.
     * Folder markers (`a/`) are left out: they are folders, which merge. A listing that fails
     * leaves its folder unchecked, as a destination that cannot be listed is.
     */
    private drain(scope: ConnectionScope, folderId: string): Observable<string[]> {
        return defer(() => this.storage.for(scope).listPaged(scope, folderId)).pipe(
            mergeMap(page => page.files),
            map(file => file.key),
            filter(key => !key.endsWith('/')),
            toArray(),
            catchError(() => of([] as string[])),
        );
    }
}

/**
 * A numbered name for each file of the batch whose name an earlier file of it already took, so the
 * two do not land on one key. Folders of one name merge, as they do with the destination's own.
 */
function duplicateNames(items: readonly ExplorerItem[], top: TopLevel): Map<string, string> {
    const files = items.filter(item => !item.isFolder);
    const taken = nameSet(top.fold, [...top.files, ...top.folders, ...files.map(item => item.name)]);
    const seen = nameSet(top.fold);
    const names = new Map<string, string>();
    for (const item of files) {
        if (seen.has(item.name)) {
            const name = keepBothName(item.name, taken);
            taken.add(name);
            names.set(item.id, name);
        } else {
            seen.add(item.name);
        }
    }
    return names;
}

/** forkJoin, except that no sources is one empty answer rather than none. */
function all<T>(sources: Observable<T>[]): Observable<T[]> {
    return sources.length ? forkJoin(sources) : of([]);
}

/** The folder a batch writes into, as the user reads it: scope-relative, or the root's name. */
export function destinationLabel(scope: ConnectionScope, folder: string): string {
    const relative = toRelativeKey(scope, folder).replace(/\/$/, '');
    return relative || scopeRootLabel(scope);
}

/**
 * Every name each folder holds or will hold, by folder key, built in one pass over the batch: each
 * file, and each folder on the way down to it, since a kept copy must not take a subfolder's name
 * either.
 */
function takenNames(folder: string, topNames: readonly string[], keys: readonly string[],
                    fold?: NameFold): Map<string, Set<string>> {
    // Keyed by folder as the destination compares paths, so `Docs/` and `docs/` share one entry.
    const taken = new FoldedKeys<Set<string>>(fold);
    taken.set(folder, nameSet(fold, topNames));
    for (const key of keys) {
        for (let path = key; path.length > folder.length; path = parentOf(path)) {
            const parent = parentOf(path);
            if (!taken.has(parent)) {
                taken.set(parent, nameSet(fold));
            }
            taken.get(parent).add(baseName(path));
        }
    }
    return taken;
}

/** A Map keyed by folder path, as the destination compares paths. */
class FoldedKeys<V> extends Map<string, V> {
    constructor(private readonly fold?: NameFold) {
        super();
    }

    private key(path: string): string {
        return this.fold ? this.fold(path) : path;
    }

    override get(path: string): V | undefined {
        return super.get(this.key(path));
    }

    override set(path: string, value: V): this {
        return super.set(this.key(path), value);
    }

    override has(path: string): boolean {
        return super.has(this.key(path));
    }
}

/**
 * Turns the answers into a plan. Save as copy picks a name nothing in that folder holds — not the
 * listing, not another file of this batch, not a name an earlier copy took.
 */
function buildPlan(conflicts: readonly Conflict[], choices: ReadonlyMap<string, ConflictChoice>,
                   taken: Map<string, Set<string>>): WritePlan {
    const skip = new Set<string>();
    const renames = new Map<string, string>();
    for (const conflict of conflicts) {
        const choice = choices.get(conflict.key) ?? 'skip';
        if (choice === 'skip') {
            skip.add(conflict.key);
        } else if (choice === 'keepBoth') {
            const parent = parentOf(conflict.key);
            const names = taken.get(parent);
            const name = keepBothName(baseName(conflict.key), names);
            names.add(name);
            renames.set(conflict.key, parent + name);
        }
    }
    return { skip, renames };
}
