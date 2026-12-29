import { Component, DestroyRef, OnInit, Type, inject, ChangeDetectionStrategy } from '@angular/core';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { map } from 'rxjs';
import { ExplorerItem } from '../../common/explorer-item';
import { ConnectionScope } from '../../common/connection-scope';
import { fileIconClass } from '../../common/file-icon';
import { sizeLabel } from '../../common/format-bytes';
import { getFileExtension } from '../../common/key-path';
import { FileViewService } from '../../file-actions/file-viewer/FileViewService';
import { FileDownloaderService } from '../../file-actions/file-downloader/file-downloader.service';
import { summarizeError } from '../../../../service/app-messages.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { AuthService } from '../../../../service/auth.service';
import { FeaturesService } from '../../../../service/features.service';
import { loginAvailable } from '../../../../service/login-availability';
import { PUBLIC_LINK_PANELS, contributed } from '../../../../extension-points/extension-points';
import { tabStorage } from '../../../../service/tab-storage';
import { defaultOrder } from '../../common/entry-sort';
import { PublicLinkView, PublicLinkVisit } from '../../../../extension-points/public-link-visit';
import {
    AddedPublicLink, LINK_DATE_FORMAT, PublicLinkApiService, PublicLinkInfo, publicLinkError,
} from '../public-link-api.service';
import { publicItemRow, publicLinkScope } from '../public-link.connector';
import { FolderOpener } from '../../service/folder-opener.service';

type PageState =
    | { kind: 'loading' }
    | { kind: 'failed'; title: string; detail: string; reason: 'expired' | 'not_found' | 'other' }
    | { kind: 'password'; error?: string; busy?: boolean }
    | { kind: 'file'; info: PublicLinkInfo }
    | { kind: 'folder'; info: PublicLinkInfo };

/** One folder or file in the tree. A folder's children are read the first time it opens. */
export interface TreeNode {
    item: ExplorerItem;
    depth: number;
    expanded: boolean;
    loading: boolean;
    /** Null until the folder is first opened; always null for a file. */
    children: TreeNode[] | null;
    nextToken: string | null;
    error: string;
    /** The folder it sits in; null for the shared folder itself. */
    parent: TreeNode | null;
}

/** A line of the tree as drawn: a node, or the Load more / status line under a folder's rows. */
export type TreeLine =
    | { kind: 'node'; node: TreeNode }
    | { kind: 'more' | 'loading' | 'error' | 'empty'; node: TreeNode };

/** The actions that need an account, each with what the visitor is told when they tap it. */
export interface LockedAction { id: 'search' | 'copy' | 'mcp'; label: string; icon: string; hint: string }

export const LOCKED_ACTIONS: readonly LockedAction[] = [
    { id: 'search', label: 'Search', icon: 'sv-icon sv-icon-search',
        hint: 'Sign in to search this folder. It is added to your StreamVessel, read-only.' },
    { id: 'copy', label: 'Copy to my storage', icon: 'sv-icon sv-icon-copy',
        hint: 'Sign in to copy these files to your own storage.' },
    { id: 'mcp', label: 'Use with MCP', icon: 'sv-icon sv-icon-link',
        hint: 'Sign in to read these files from Claude or any MCP client, read-only.' },
];

/** A link a visitor is adding, or has added, to their own account. */
export type AddState =
    | { kind: 'idle' | 'adding' }
    | { kind: 'added' | 'owned'; added: AddedPublicLink }
    | { kind: 'already_shared' }
    | { kind: 'failed'; reason: string };

/** Set when a locked action sends the visitor to sign in, so the link is added once they are back. */
const ADD_AFTER_SIGN_IN_KEY = 'sv_public_link_add_after_sign_in';

/**
 * What a visitor holding a public link sees, signed in or not: a password prompt where the link
 * has one, then the shared file, or the shared folder as a tree whose folders open in place. Files
 * open in the app's own viewer window, through `PublicLinkConnector`. Nothing about where the
 * visitor is in the tree goes into the URL.
 *
 * Signed out, a visitor also sees what an account adds (`LOCKED_ACTIONS`); viewing and
 * downloading never need one. Signed in, they can add a folder link to their account, where it
 * is a read-only shared connection: search, copying and MCP work there as for any shared
 * connection. Coming back from a locked action's sign-in adds it at once. What a build adds to invite them is contributed through
 * `PUBLIC_LINK_PANELS`, which reads the page through `PublicLinkVisit`.
 */
@Component({
    selector: 'app-public-link-page',
    templateUrl: './public-link-page.component.html',
    styleUrls: ['./public-link-page.component.scss'],
    standalone: false,
    changeDetection: ChangeDetectionStrategy.Eager,
    providers: [FolderOpener],
})
export class PublicLinkPageComponent implements OnInit {
    private readonly route = inject(ActivatedRoute);
    private readonly router = inject(Router);
    private readonly api = inject(PublicLinkApiService);
    private readonly viewer = inject(FileViewService);
    private readonly downloader = inject(FileDownloaderService);
    private readonly auth = inject(AuthService);
    private readonly analytics = inject(AnalyticsService);
    private readonly visit = inject(PublicLinkVisit);
    private readonly folders = inject(FolderOpener);
    private readonly destroyRef = inject(DestroyRef);

    readonly dateFormat = LINK_DATE_FORMAT;
    private readonly server = inject(ServerFeatures);
    get mcpShown(): boolean {
        return this.server.shown('mcp') && this.info?.mcp !== false;
    }
    /**
     * Whether a visitor can add this folder link to their account, which Search, Copy and MCP on it
     * rely on: an added link needs both sharing and public links served.
     */
    get linkAddable(): boolean {
        return this.server.shown('receiveShares') && !this.server.switchedOff('publicLinks');
    }
    /** Read per use: this page never waits for the server's answer, so it can arrive while it shows. */
    get lockedActions(): readonly LockedAction[] {
        return this.mcpShown ? LOCKED_ACTIONS : LOCKED_ACTIONS.filter(action => action.id !== 'mcp');
    }
    readonly panels: Type<unknown>[] = contributed(inject(PUBLIC_LINK_PANELS, { optional: true }));
    private readonly loginAvailable = loginAvailable(inject(FeaturesService));

    state: PageState = { kind: 'loading' };
    password = '';
    token = '';
    scope: ConnectionScope | null = null;

    /** The shared folder's own rows; folders below it hold theirs. */
    root: TreeNode | null = null;
    /** The tree as drawn: every open folder's rows under it, each folder's status line last.
     *  Rebuilt when the tree changes, not on every change-detection pass. */
    lines: TreeLine[] = [];
    /** Signed out where this build has sign-in. */
    private signedOutVisitor = false;
    /** Signed in where this build has sign-in. */
    private signedInVisitor = false;
    /** The locked actions show: signed out, and the link could be added once signed in. */
    get showLocked(): boolean { return this.signedOutVisitor && this.linkAddable; }
    /** The locked action last tapped, whose explanation shows under the row of them. */
    lockedHint: LockedAction | null = null;
    /** The visitor may add a folder link to their account. */
    get canAdd(): boolean { return this.signedInVisitor && this.linkAddable; }
    add: AddState = { kind: 'idle' };

    private autoOpened = false;
    private lockedShownTracked = false;

    ngOnInit(): void {
        this.route.paramMap.pipe(
            map(params => params.get('token') ?? ''),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(token => {
            this.token = token;
            this.scope = publicLinkScope(token);
            this.load();
        });
        this.auth.signedIn$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(signedIn => {
            this.signedOutVisitor = this.loginAvailable && !signedIn;
            this.signedInVisitor = this.loginAvailable && signedIn;
            if (!this.showLocked) { this.lockedHint = null; }
            this.trackLockedShown();
            this.addIfAskedBeforeSignIn();
        });
        this.destroyRef.onDestroy(() => this.visit.show(null));
    }

    get name(): string {
        return 'info' in this.state ? this.state.info.name ?? '' : '';
    }

    get info(): PublicLinkInfo | null {
        return 'info' in this.state ? this.state.info : null;
    }

    get fileIcon(): string {
        return fileIconClass(this.name);
    }


    size(bytes: number | null | undefined): string {
        return sizeLabel(bytes);
    }

    trackLine(_index: number, line: TreeLine): string {
        return line.kind === 'node' ? line.node.item.id : `${line.kind}:${line.node.item.id}`;
    }

    unlock(): void {
        if (this.state.kind !== 'password' || !this.password) { return; }
        this.state = { kind: 'password', busy: true };
        this.api.unlock(this.token, this.password).subscribe({
            next: () => {
                this.password = '';
                this.load();
            },
            error: err => {
                const code = publicLinkError(err);
                this.setState({ kind: 'password', error: code === 'wrong_password' ? 'That password is not right.'
                    : code === 'too_many_attempts' ? 'Too many wrong passwords. Try again in a few minutes.'
                        : summarizeError(err, 'The password could not be checked') });
            },
        });
    }

    /** A folder opens or closes in place; a file opens in the viewer with the files beside it. */
    activate(node: TreeNode): void {
        if (node.item.isFolder) {
            this.toggle(node);
            return;
        }
        const siblings = (node.parent?.children ?? []).filter(n => !n.item.isFolder).map(n => n.item);
        this.viewer.open({ storageDescriptor: this.scope!, items: siblings, index: Math.max(0, siblings.indexOf(node.item)) });
        this.visit.engage('view');
    }

    toggle(node: TreeNode): void {
        node.expanded = !node.expanded;
        if (node.expanded && node.children === null) {
            this.loadChildren(node);
        }
        this.refreshLines();
    }

    download(item: ExplorerItem): void {
        this.downloader.download({ storageDescriptor: this.scope!, key: item.id, name: item.name });
        this.visit.engage('download');
    }

    viewFile(): void {
        const row = this.fileRow();
        if (row) {
            this.viewer.open({ storageDescriptor: this.scope!, items: [row], index: 0 });
            this.visit.engage('view');
        }
    }

    downloadFile(): void {
        const row = this.fileRow();
        if (row) {
            this.download(row);
        }
    }

    /** Load more, and Try again after a failed page: both carry on from where the folder stopped. */
    continueListing(node: TreeNode): void {
        this.loadChildren(node, node.nextToken ?? undefined);
    }

    showLockedHint(action: LockedAction): void {
        this.lockedHint = this.lockedHint?.id === action.id ? null : action;
    }

    signIn(): void {
        this.analytics.trackSignInPromptClicked('public_link');
        tabStorage.set(ADD_AFTER_SIGN_IN_KEY, this.token);
        this.auth.login(this.router.url, 'public_link');
    }

    /** Adds the folder to the visitor's account, as a read-only shared connection. */
    addToAccount(): void {
        if (this.add.kind === 'adding') { return; }
        this.add = { kind: 'adding' };
        this.api.add(this.token).subscribe({
            next: added => this.add = { kind: added.owned ? 'owned' : 'added', added },
            error: err => {
                const code = publicLinkError(err);
                if (code === 'password_required') {
                    this.add = { kind: 'idle' };
                    this.setState({ kind: 'password' });
                    return;
                }
                this.add = code === 'already_shared' ? { kind: 'already_shared' }
                    : { kind: 'failed', reason: summarizeError(err, 'The folder could not be added') };
            },
        });
    }

    /** Opens the added folder in the app's Explorer, where search and copy work as anywhere. */
    /** Opens the linked folder itself, not the connection's root or its last bucket. */
    openInExplorer(): void {
        if (this.add.kind !== 'added' && this.add.kind !== 'owned') { return; }
        const { connectionId, bucket, keyPrefix } = this.add.added;
        const openConnection = () =>
            void this.router.navigate(['/s3-explorer'], { queryParams: { open: connectionId } });
        this.folders.open(connectionId, bucket, keyPrefix, { includeShared: this.add.kind === 'added' }).subscribe({
            next: result => { if (result === 'connectionGone') { openConnection(); } },
            error: openConnection,
        });
    }

    /** Once the folder is shown to a visitor who signed in from one of its locked actions. */
    private addIfAskedBeforeSignIn(): void {
        if (this.canAdd && this.state.kind === 'folder' && this.add.kind === 'idle'
            && tabStorage.get(ADD_AFTER_SIGN_IN_KEY) === this.token) {
            tabStorage.remove(ADD_AFTER_SIGN_IN_KEY);
            this.addToAccount();
        }
    }

    private load(): void {
        this.setState({ kind: 'loading' });
        this.root = null;
        this.refreshLines();
        this.api.info(this.token).subscribe({
            next: info => {
                if (info.passwordRequired) {
                    this.setState({ kind: 'password' });
                    return;
                }
                if (info.folder) {
                    this.setState({ kind: 'folder', info });
                    this.addIfAskedBeforeSignIn();
                    this.root = folderNode({ id: '', parentId: '', name: info.name ?? '', displayPath: '', isFolder: true,
                        extension: '', permission: 'READ' }, null);
                    this.root.expanded = true;
                    this.loadChildren(this.root);
                    return;
                }
                this.setState({ kind: 'file', info });
                if (!this.autoOpened) {
                    this.autoOpened = true;
                    this.viewFile();
                }
            },
            error: err => this.setState(failure(err)),
        });
    }

    private loadChildren(node: TreeNode, continuationToken?: string): void {
        node.loading = true;
        node.error = '';
        this.refreshLines();
        this.api.listFolder(this.token, node.item.id, continuationToken).subscribe({
            next: page => {
                const children = page.items.map(item => folderNode(publicItemRow(item), node));
                node.children = [...(continuationToken ? node.children ?? [] : []), ...children]
                    .sort((a, b) => defaultOrder(a.item, b.item));
                node.nextToken = page.nextContinuationToken;
                node.loading = false;
                this.refreshLines();
            },
            error: err => {
                node.loading = false;
                if (publicLinkError(err) === 'password_required') {
                    this.setState({ kind: 'password' });
                    return;
                }
                node.error = summarizeError(err, 'This folder could not be listed');
                this.refreshLines();
            },
        });
    }

    private refreshLines(): void {
        const lines: TreeLine[] = [];
        if (this.root) { appendLines(this.root, lines); }
        this.lines = lines;
    }

    private setState(state: PageState): void {
        this.state = state;
        this.visit.show(viewOf(state));
        this.trackLockedShown();
    }

    /** Once per page, when the locked actions are first on screen with something shared beside them. */
    private trackLockedShown(): void {
        if (!this.lockedShownTracked && this.showLocked && (this.state.kind === 'folder' || this.state.kind === 'file')) {
            this.lockedShownTracked = true;
            this.analytics.trackSignInPromptShown('public_link');
        }
    }

    private fileRow(): ExplorerItem | null {
        const info = this.info;
        if (!info || info.folder) { return null; }
        const name = info.name ?? '';
        return {
            id: '', parentId: '', name, displayPath: name, isFolder: false, extension: getFileExtension(name),
            size: info.size ?? undefined, lastModified: info.lastModified ?? undefined, permission: 'READ',
        };
    }
}

/** The shared folder itself has no parent and sits one level above its rows (depth -1). */
function folderNode(item: ExplorerItem, parent: TreeNode | null): TreeNode {
    return { item, depth: parent ? parent.depth + 1 : -1, expanded: false, loading: false, children: null,
        nextToken: null, error: '', parent };
}

function appendLines(node: TreeNode, lines: TreeLine[]): void {
    for (const child of node.children ?? []) {
        lines.push({ kind: 'node', node: child });
        if (child.item.isFolder && child.expanded) {
            appendLines(child, lines);
        }
    }
    const status = node.loading ? 'loading' : node.error ? 'error' : node.nextToken ? 'more'
        : node.children && !node.children.length ? 'empty' : null;
    if (status) {
        lines.push({ kind: status, node });
    }
}

function viewOf(state: PageState): PublicLinkView {
    return state.kind === 'failed' ? { kind: 'failed', reason: state.reason } : { kind: state.kind };
}

function failure(err: unknown): PageState {
    switch (publicLinkError(err)) {
        case 'not_found':
            return { kind: 'failed', reason: 'not_found', title: 'This link does not exist',
                detail: 'It may have been removed by the person who shared it, or the address is incomplete.' };
        case 'expired':
            return { kind: 'failed', reason: 'expired', title: 'This link has expired',
                detail: 'Ask the person who shared it for a new one.' };
        default:
            return { kind: 'failed', reason: 'other', title: 'This link could not be opened',
                detail: summarizeError(err, 'Something went wrong. Try again later.') };
    }
}
