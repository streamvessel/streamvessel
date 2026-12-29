import { Injectable } from '@angular/core';
import { S3Object } from "../../service/dto/s3-object";
import { TreeNode } from "primeng/api";
import { isBranch, listingId, moreLast, parentNodeOf, S3ObjectNode } from "./s3-object-node";
import { getFileExtension } from "../../common/key-path";
import { asFolderPrefix } from "./node-key";
import { setFolderLastModified, sortTreeByDefaultOrder } from "./tree-operations";
import { compareEntries } from "../../common/entry-sort";
import { nodeToSortable } from "./node-to-sortable";
import { S3StateService } from "../../service/s3-state.service";
import { catchError, forkJoin, Observable, of, Subject, Subscription } from "rxjs";
import { map, switchMap } from "rxjs/operators";
import { ConnectionScope, toRelativeKey } from "../../common/connection-scope";
import { TreeTableSortEvent } from "primeng/treetable";
import { ConnectorRegistry } from "../../connectors/connector-registry.service";
import { FolderListing, ListOptions } from "../../connectors/connector";
import { folderPage } from "../../connectors/folder-page";
import { FolderPageStep, pagedFolder } from "../../common/paged-folder";
import { ExplorerItem, parentOf } from "../../common/explorer-item";
import { toExplorerItem } from "./explorer-item-adapter";

/** What the Type column shows for a folder row, which carries no extension of its own. */
const FOLDER_TYPE = 'Folder';

/** A listed folder's pages after the first: the reserve its pager holds, and what shows it. */
interface NodePager {
    root: TreeNode<S3ObjectNode>;
    more$: Subject<void>;
    /** Rows that left this folder: its pages fetched ahead leave them out (pagedFolder). */
    removed$: Subject<string>;
    subscription: Subscription;
}

/** A page that landed after the first, in the tree under `root`; `error` when it failed. */
export interface TreePageEvent {
    root: TreeNode<S3ObjectNode>;
    error?: unknown;
}

@Injectable({
    providedIn: 'root'
})
export class ExplorerService {

    /**
     * Every page after a folder's first lands here rather than through `loadFiles`, which emits
     * once: the tree it went into has changed and should be drawn again.
     */
    readonly pageAdded$ = new Subject<TreePageEvent>();

    private readonly pagers = new Map<TreeNode<S3ObjectNode>, NodePager>();
    /** Trees already released: a first page still in flight for one must not leave a pager behind. */
    private readonly released = new WeakSet<TreeNode<S3ObjectNode>>();

    constructor(private storage: ConnectorRegistry, private stateService: S3StateService) {
    }

    /**
     * The folder's first page (a folder can hold millions of objects). Emits once, then
     * completes; the next page is fetched behind it and held for `loadMore`, and the folder ends
     * in a Load more row while pages remain.
     */
    loadFiles(storageDescriptor: ConnectionScope, treeRoot: TreeNode, node: TreeNode,
              opts: ListOptions = {}): Observable<TreeNode<S3ObjectNode>[]> {
        const listed: TreeNode<S3ObjectNode> = node ?? treeRoot;
        return this.listPaged(storageDescriptor, treeRoot, listingId(listed.data), () => listed, opts);
    }

    /** A row left `folder`, so no later page of that folder shows it again, loaded or not. */
    markRemoved(folder: TreeNode<S3ObjectNode>, id: string): void {
        this.pagers.get(folder)?.removed$.next(id);
    }

    /**
     * A folder a transfer emptied may be gone (an S3 prefix exists only while something sits
     * under it), which only its parent's listing can say. Lists the parent, drops the children
     * it no longer names, and goes on up while that empties the parent too. Drops nothing unless
     * the listing is the whole folder: a missing row may be on a later page. Changes nodes in
     * place, so the rows on screen stay.
     */
    pruneEmptied(sd: ConnectionScope, treeRoot: TreeNode<S3ObjectNode>,
                 emptied: TreeNode<S3ObjectNode>, opts: ListOptions = {}): Observable<TreeNode<S3ObjectNode>[]> {
        const parent = emptied.parent
            ?? this.findNode(parentOf(emptied.data.id), treeRoot, sd)
            ?? treeRoot;
        // Only what the tree held when the listing was asked for: a row that lands meanwhile is
        // not in the listing, and is not gone.
        const asked = new Set((parent.children ?? []).map(child => child.data.id));
        return folderPage(this.storage.for(sd), sd, listingId(parent.data), opts).pipe(
            switchMap(page => {
                if (page.nextToken !== undefined) {
                    return of(finishTree(treeRoot));
                }
                const listed = new Set(page.rows.map(row => row.id));
                const gone = (parent.children ?? []).filter(child => !child.data?.more
                    && asked.has(child.data.id) && !listed.has(child.data.id));
                gone.forEach(child => this.removeNode(treeRoot, child));
                const parentEmptied = gone.length > 0 && parent !== treeRoot
                    && (parent.children ?? []).length === 0;
                return parentEmptied ? this.pruneEmptied(sd, treeRoot, parent, opts) : of(finishTree(treeRoot));
            }),
        );
    }

    /** The Load more row was used: shows the page its folder holds in reserve. */
    loadMore(treeRoot: TreeNode<S3ObjectNode>, more: TreeNode<S3ObjectNode>): void {
        this.pagers.get(parentNodeOf(treeRoot, more))?.more$.next();
    }

    /** Stops every pager of the tree under `root`: the tree has been rebuilt, or is gone. */
    release(root: TreeNode<S3ObjectNode> | undefined): void {
        if (root) { this.released.add(root); }
        for (const [node, pager] of this.pagers) {
            if (pager.root === root) {
                pager.subscription.unsubscribe();
                this.pagers.delete(node);
            }
        }
    }

    /**
     * Lists `id` a page at a time. `place` names the node the pages go under, and is asked only
     * once the first page has landed, so a folder whose listing fails is never put into the tree.
     */
    private listPaged(storageDescriptor: ConnectionScope, treeRoot: TreeNode<S3ObjectNode>, id: string,
                      place: () => TreeNode<S3ObjectNode>, opts: ListOptions = {}): Observable<TreeNode<S3ObjectNode>[]> {
        const connector = this.storage.for(storageDescriptor);
        return new Observable<TreeNode<S3ObjectNode>[]>(subscriber => {
            const more$ = new Subject<void>();
            const removed$ = new Subject<string>();
            const subscription = new Subscription();
            let listed: TreeNode<S3ObjectNode> | undefined;
            const stop = () => {
                subscription.unsubscribe();
                if (listed && this.pagers.get(listed)?.subscription === subscription) { this.pagers.delete(listed); }
            };
            subscription.add(pagedFolder(token => folderPage(connector, storageDescriptor, id, { ...opts, token }), more$,
                removed$).subscribe({
                next: step => {
                    if (!listed) {
                        listed = place();
                        this.pagers.get(listed)?.subscription.unsubscribe();
                        const nodes = this.applyPage(storageDescriptor, treeRoot, listed, step);
                        if (this.released.has(treeRoot)) {
                            stop();
                        } else {
                            this.pagers.set(listed, { root: treeRoot, more$, removed$, subscription });
                        }
                        subscriber.next(nodes);
                        subscriber.complete();
                        return;
                    }
                    this.applyPage(storageDescriptor, treeRoot, listed, step);
                    this.pageAdded$.next({ root: treeRoot });
                },
                error: error => {
                    stop();
                    if (listed) {
                        // The pages shown stay, and the Load more row goes.
                        listed.children = listed.children?.filter(child => !child.data?.more);
                        finishTree(treeRoot);
                        this.pageAdded$.next({ root: treeRoot, error });
                    } else {
                        subscriber.error(error);
                    }
                },
            }));
            // Cancelled with the caller only until the first page lands; after that the pager is
            // the tree's, and `release` ends it.
            return () => { if (!listed) { stop(); } };
        });
    }

    private applyPage(storageDescriptor: ConnectionScope,
                      treeRoot: TreeNode<S3ObjectNode>,
                      listed: TreeNode<S3ObjectNode>,
                      step: FolderPageStep): TreeNode<S3ObjectNode>[] {
        if (step.first) {
            this.applyListing(storageDescriptor, treeRoot, listed, { rows: step.rows, folderPermission: step.folderPermission });
            if (!step.complete) {
                // A re-list starts again at page one, so rows a previous pager brought in from later
                // pages go with it and come back with their own page. An open folder stays open.
                const onPage = new Set(step.rows.map(row => row.id));
                listed.children = listed.children.filter(child => onPage.has(child.data.id) || child.expanded);
            }
        } else {
            step.rows.forEach(row => this.mergeRow(storageDescriptor, listed, row));
        }
        listed.children = (listed.children ?? []).filter(child => !child.data?.more);
        if (!step.complete) {
            listed.children.push({ parent: listed, leaf: true, data: { id: `${listingId(listed.data)}\u0000more`, more: true } });
        }
        return finishTree(treeRoot);
    }

    private applyListing(storageDescriptor: ConnectionScope,
                         treeRoot: TreeNode<S3ObjectNode>,
                         listed: TreeNode<S3ObjectNode>,
                         listing: FolderListing): TreeNode<S3ObjectNode>[] {
        // Absent is "no answer", not "unrestricted" — see FolderListing.folderPermission.
        if (listing.folderPermission !== undefined) {
            if (listed.data.contentsId) {
                listed.data.contentsPermission = listing.folderPermission;
            } else {
                listed.data.permission = listing.folderPermission;
            }
        }
        if (!listed.children) {
            listed.children = [];
        }
        listing.rows.forEach(row => this.mergeRow(storageDescriptor, listed, row));
        return finishTree(treeRoot);
    }

    private mergeRow(storageDescriptor: ConnectionScope,
                     parent: TreeNode<S3ObjectNode>,
                     row: ExplorerItem): TreeNode<S3ObjectNode> {
        const contentsId = this.contentsIdOf(storageDescriptor, row);
        let node = childById(parent, row.id);
        const isNew = !node;
        if (isNew) {
            // An archive restored open before its folder was listed was grafted as the folder
            // of its contents; it becomes the archive's row, keeping its contents and state.
            const grafted = contentsId ? childById(parent, contentsId) : undefined;
            if (grafted) {
                grafted.data.id = row.id;
                grafted.data.contentsPermission = grafted.data.permission;
            }
            node = grafted ?? { parent, data: { id: row.id } };
            if (!grafted) {
                if (!parent.children) {
                    parent.children = [];
                }
                parent.children.push(node);
            }
        }
        node.data.name = row.name;
        node.data.folder = row.isFolder;
        node.data.extension = row.isFolder ? FOLDER_TYPE : row.extension;
        node.data.size = row.size;
        node.data.lastModified = row.lastModified;
        node.data.permission = row.permission;
        node.data.history = row.history;
        node.data.rank = row.rank;
        if (row.deleted) { node.data.deleted = true; } else { delete node.data.deleted; }
        node.data.contentsId = contentsId;
        node.leaf = !isBranch(node.data);
        if (isNew && isBranch(node.data) && this.stateService.isPathExpanded(storageDescriptor, listingId(node.data))) {
            node.expanded = true;
        }
        return node;
    }

    /** What a file row expands to, when the connector browses it as a folder (an archive). */
    private contentsIdOf(storageDescriptor: ConnectionScope, row: ExplorerItem): string | undefined {
        return row.isFolder ? undefined : this.storage.for(storageDescriptor).openAsFolder?.(row);
    }

    buildTree(storageDescriptor: ConnectionScope, treeRoot: TreeNode, s3Objects: S3Object[], expanded: boolean = false): TreeNode<S3ObjectNode>[] {
        s3Objects.forEach((s3Object: S3Object) => {
            this.addNewS3ObjectToTree(storageDescriptor, s3Object, treeRoot, expanded);
        });
        return finishTree(treeRoot);
    }

    addNewS3ObjectToTree(storageDescriptor: ConnectionScope,
                         s3Object: S3Object,
                         treeRoot: TreeNode<S3ObjectNode>,
                         expanded: boolean) {
        let currentNode = treeRoot;
        let parentNode = treeRoot;
        const relativeKey = toRelativeKey(storageDescriptor, s3Object.key);
        const pathComponents = relativeKey.split('/');
        const namesFolder = pathComponents[pathComponents.length - 1] === '';
        const lastNamed = pathComponents.length - (namesFolder ? 2 : 1);
        for (let i = 0; i < pathComponents.length; i++) {
            const pathComponent = pathComponents[i];

            // The empty component means this key IS the folder's own marker row — the one moment
            // the folder's stamped level is in hand. Re-assigned on every re-list, because a node
            // matched by name below is otherwise never refreshed.
            if (!pathComponent) {
                currentNode.data.permission = s3Object.permission;
                return;
            }

            if (!currentNode.children) {
                currentNode.children = [];
            }

            // The row being inserted is matched exactly, as the shape the key names, so it
            // cannot land on the other row of that name; the folders above it take either,
            // since a file can hold rows. A key ending in a slash names a folder.
            const exact = i === lastNamed;
            let childNode = exact
                ? childById(currentNode, namesFolder
                    ? childFolderId(currentNode, pathComponent)
                    : childFileId(currentNode, pathComponent))
                : childAt(currentNode, pathComponent);

            if (!childNode) {
                childNode = {
                    parent: currentNode,
                    leaf: false,
                    data: {
                        id: childFolderId(currentNode, pathComponent),
                        name: pathComponent,
                        folder: true,
                        extension: FOLDER_TYPE,
                    }
                };

                if (this.stateService.isPathExpanded(storageDescriptor, childNode.data.id)) {
                    childNode.expanded = true;
                }
                currentNode.children.push(childNode);
            }
            if (expanded) {
                childNode.expanded = expanded;
            }

            parentNode = currentNode;
            currentNode = childNode;
        }
        // Grown the same way as the folders above it rather than taken from the key: the two
        // are the same string for anything under this pane's root, and a key from outside it
        // would otherwise address a row nothing could find again.
        currentNode.data.id = childFileId(parentNode, currentNode.data.name);
        currentNode.data.extension = getFileExtension(currentNode.data.name);
        currentNode.data.folder = false;
        currentNode.data.size = s3Object.size;
        currentNode.data.lastModified = s3Object.lastModified;
        currentNode.data.permission = s3Object.permission;
        currentNode.data.history = s3Object.history;
        currentNode.data.contentsId = this.contentsIdOf(storageDescriptor, toExplorerItem(currentNode, storageDescriptor));
        currentNode.leaf = !isBranch(currentNode.data);
    }

    removeNode(treeRoot: TreeNode<S3ObjectNode>, needle: TreeNode<S3ObjectNode>) {
        if (needle.children) {
            needle.children.forEach(child => child.parent = null)
        }

        const holder = parentNodeOf(treeRoot, needle);
        this.markRemoved(holder, needle.data.id);
        holder.children = holder.children.filter(n => n.data.id !== needle.data.id);
        needle.parent = null;
        return treeRoot.children;
    }

    onSort(event: TreeTableSortEvent) {
        event.data.sort((node1: TreeNode<S3ObjectNode>, node2: TreeNode<S3ObjectNode>) => moreLast(node1, node2)
            || compareEntries(event.field, nodeToSortable(node1), nodeToSortable(node2), event.order));
    }

    /**
     * Re-opens the folders left expanded, or only those at or under `under`. A stored id is
     * already the address the connector answers to: absolutising it again doubles a scoped
     * root prefix.
     */
    loadExpandedNodeFiles(storageDescriptor: ConnectionScope,
                          treeRoot: TreeNode<S3ObjectNode>,
                          under = '', opts: ListOptions = {}): Observable<TreeNode<S3ObjectNode>[]> {
        const ids = this.stateService.getAllExpandedPaths(storageDescriptor).filter(id => id.startsWith(under));
        if (!ids.length) {
            return of(finishTree(treeRoot));
        }
        const connector = this.storage.for(storageDescriptor);
        return forkJoin(ids.map(id => connector.ancestors(storageDescriptor, id).pipe(
            switchMap(chain => this.listPaged(storageDescriptor, treeRoot, id, () => this.restoreFolder(storageDescriptor, treeRoot, chain), opts)),
            // A folder that has gone since it was saved skips itself rather than costing
            // the rest of the restore.
            catchError(() => of(undefined)),
        ))).pipe(map(() => finishTree(treeRoot)));
    }

    /** Puts a saved folder back where its chain says, open, for its first page to fill. */
    private restoreFolder(storageDescriptor: ConnectionScope,
                          treeRoot: TreeNode<S3ObjectNode>,
                          chain: ExplorerItem[]): TreeNode<S3ObjectNode> {
        // The chain opens with the scope root, which is treeRoot itself.
        const folder = chain.slice(1).reduce(
            (parent, entry) => this.graftFolder(storageDescriptor, parent, entry), treeRoot);
        // This one is open by definition — it is restored because it was saved open. Its
        // ancestors are not: collapsing a folder forgets only its own address, so one saved
        // inside a folder the user shut must not reopen it.
        folder.expanded = true;
        return folder;
    }

    /** A folder on the chain back to a restored one, described from the chain only when it is
     *  new: a listing that has already described it knows more. */
    private graftFolder(storageDescriptor: ConnectionScope,
                        parent: TreeNode<S3ObjectNode>,
                        entry: ExplorerItem): TreeNode<S3ObjectNode> {
        // An archive is on the chain under its contents id; its row is filed under its key.
        const node = childByListingId(parent, entry.id) ?? this.mergeRow(storageDescriptor, parent, entry);
        node.expanded = this.stateService.isPathExpanded(storageDescriptor, listingId(node.data));
        return node;
    }

    /**
     * A row the walk is looking for whose page has not loaded: put in now so it can be shown, and
     * merged, not doubled, when its page arrives. Only where the folder has pages left, since a
     * fully listed folder without it really does not hold it.
     */
    private graftUnlisted(storageDescriptor: ConnectionScope, treeRoot: TreeNode<S3ObjectNode>,
                          parent: TreeNode<S3ObjectNode>, name: string, asFile: boolean): TreeNode<S3ObjectNode> | undefined {
        if (!hasMorePages(parent)) {
            return undefined;
        }
        const id = asFile ? childFileId(parent, name) : childFolderId(parent, name);
        const node = this.mergeRow(storageDescriptor, parent, {
            id, parentId: listingId(parent.data), name, isFolder: !asFile,
            displayPath: toRelativeKey(storageDescriptor, id), extension: asFile ? getFileExtension(name) : '',
        });
        finishTree(treeRoot);
        return node;
    }

    findNode(key: string, treeRoot: TreeNode<S3ObjectNode>, storageDescriptor?: ConnectionScope): TreeNode<S3ObjectNode> | undefined {
        let currentNode = treeRoot;
        const relativeKey = toRelativeKey(storageDescriptor, key);
        const pathComponents = relativeKey.split('/').filter(component => component !== '');

        if (pathComponents.length === 0) {
            return undefined;
        }

        const preferFile = !key.endsWith('/');
        for (let i = 0; i < pathComponents.length; i++) {
            const last = i === pathComponents.length - 1;
            currentNode = childAt(currentNode, pathComponents[i], last && preferFile);
            if (!currentNode) {
                return undefined;
            }
        }
        return currentNode;
    }

    locateKey(
        storageDescriptor: ConnectionScope,
        treeRoot: TreeNode<S3ObjectNode>,
        key: string,
    ): Observable<TreeNode<S3ObjectNode> | undefined> {
        // The tree is built relative to the connection's rootPrefix (it is
        // stripped in addNewS3ObjectToTree), but `key` here is absolute — strip
        // rootPrefix before walking, mirroring findNode.
        const relativeKey = toRelativeKey(storageDescriptor, key);
        const segments = relativeKey.split('/').filter(Boolean);
        if (segments.length === 0) {
            return of(undefined);
        }

        const walk = (
            currentNode: TreeNode<S3ObjectNode>,
            depth: number,
        ): Observable<TreeNode<S3ObjectNode> | undefined> => {
            if (depth === segments.length) {
                return of(currentNode);
            }
            const segment = segments[depth];
            const preferFile = depth === segments.length - 1 && !key.endsWith('/');
            const existing = childAt(currentNode, segment, preferFile);

            const proceed = (node: TreeNode<S3ObjectNode> | undefined): Observable<TreeNode<S3ObjectNode> | undefined> => {
                if (!node) {
                    return of(undefined);
                }
                if (depth < segments.length - 1 && !node.expanded) {
                    node.expanded = true;
                    this.stateService.saveExpandedPath(storageDescriptor, listingId(node.data));
                }
                return walk(node, depth + 1);
            };

            if (existing) {
                return proceed(existing);
            }
            return this.loadFiles(storageDescriptor, treeRoot, currentNode).pipe(
                switchMap(() => {
                    const after = childAt(currentNode, segment, preferFile)
                        ?? this.graftUnlisted(storageDescriptor, treeRoot, currentNode, segment, preferFile);
                    return proceed(after);
                }),
            );
        };

        return walk(treeRoot, 0);
    }
}

function hasMorePages(node: TreeNode<S3ObjectNode>): boolean {
    return !!node.children?.some(child => child.data?.more);
}

function finishTree(treeRoot: TreeNode<S3ObjectNode>): TreeNode<S3ObjectNode>[] {
    sortTreeByDefaultOrder(treeRoot);
    treeRoot.data.folder = true;
    setFolderLastModified(treeRoot);
    return treeRoot.children;
}

/** A child's address is its parent's listing id extended by one name; a folder's ends in a slash. */
function childFileId(parent: TreeNode<S3ObjectNode>, name: string): string {
    return asFolderPrefix(parent.data ? listingId(parent.data) : '') + name;
}

function childFolderId(parent: TreeNode<S3ObjectNode>, name: string): string {
    return childFileId(parent, name) + '/';
}

function childById(parent: TreeNode<S3ObjectNode>, id: string): TreeNode<S3ObjectNode> | undefined {
    return parent.children?.find(child => child.data?.id === id);
}

/** The child a folder id names: a folder of that id, or an archive whose contents list under it. */
function childByListingId(parent: TreeNode<S3ObjectNode>, id: string): TreeNode<S3ObjectNode> | undefined {
    return parent.children?.find(child => child.data && listingId(child.data) === id);
}

/** Both shapes answer, because a node can be a file and still hold rows. `preferFile`
 *  decides which wins where a bucket holds both. An archive's row holds only its contents,
 *  which a folder id reaches through its listing id, so it never stands in for the folder of
 *  real keys under its name. */
function childAt(parent: TreeNode<S3ObjectNode>, name: string,
                 preferFile = false): TreeNode<S3ObjectNode> | undefined {
    const asFile = childById(parent, childFileId(parent, name));
    const asFolder = childByListingId(parent, childFolderId(parent, name));
    return preferFile ? (asFile ?? asFolder) : (asFolder ?? (asFile?.data.contentsId ? undefined : asFile));
}
