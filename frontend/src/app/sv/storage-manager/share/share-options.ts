import { ConnectionScope, onAccount } from '../common/connection-scope';
import { ExplorerItem, parentOf } from '../common/explorer-item';
import { baseName } from '../common/file-types';
import { EffectiveCapabilities } from '../connectors/capabilities';
import { isObjectStorageConnector, rootNoun } from '../connectors/connector-scheme';
import { AzureBlobConnection, ConnectionBase, ConnectionTypeEnum } from '../service/dto/connection';
import { ServerFeatures, Visibility } from '../../../service/server-config/server-features.service';
import { FeaturesService } from '../../../service/features.service';
import { loginAvailable } from '../../../service/login-availability';

export type ShareMethod = 'people' | 'public' | 'presigned' | 'ai';

/** The ways that sign or grant links; AI apps are decided apart, by `aiOffered`. */
const SHARE_METHODS: readonly ShareMethod[] = ['people', 'public', 'presigned'];

/** Turns an unavailable way into one that works. */
export type ShareFix =
    | { kind: 'folder'; folder: ExplorerItem; label: string }
    | { kind: 'ai-folder'; folder: ExplorerItem; label: string }
    | { kind: 'connections'; label: string };

export interface ShareMethodState {
    method: ShareMethod;
    available: boolean;
    /** Why it is unavailable, in one sentence. */
    reason?: string;
    fix?: ShareFix;
}

/** `connection` is absent until it is read, or if it cannot be. */
export interface ShareContext {
    storageDescriptor: ConnectionScope;
    items: readonly ExplorerItem[];
    capabilities: Pick<EffectiveCapabilities, 'share'>;
    /** Inviting people: shown, coming soon (disabled, tagged) or left out, from the build and the server. */
    people: Visibility;
    /** Public links, likewise. */
    public: Visibility;
    /** AI apps: an account is possible here and the server runs MCP (`aiAppsAvailable`). Absent is off. */
    ai?: boolean;
    connection?: Pick<ConnectionBase, 'connectionName' | 'owned' | 'ownerEmail' | 'type' | 'connector'>
        & Pick<Partial<AzureBlobConnection>, 'auth'>;
}

/** People and public links that already reach the item. */
export interface ExistingAccess {
    people: number;
    publicLinks: number;
    /** Your active keys and apps limited to this folder or a folder inside it. */
    aiApps?: number;
    /** Whether one of them is limited to exactly this folder. */
    aiExact?: boolean;
}

/** S3 and Azure sign direct links; the same two, kept on the account, can be invited to or published. */
function signsLinks(ctx: Pick<ShareContext, 'capabilities'>): boolean {
    return ctx.capabilities.share === 'presigned';
}

/**
 * The ways this build offers for this connection, whether or not this selection can use them.
 * Empty means the menu shows no Share entry at all: a connector that shares nothing (Zoom,
 * Webex, GitHub, Drive, WebDAV, an archive's contents) gets no dialog of crossed-out options.
 */
export function offeredMethods(ctx: ShareGate): ShareMethod[] {
    if (!signsLinks(ctx)) { return []; }
    return SHARE_METHODS.filter(m => methodVisibility(ctx, m) !== 'hidden');
}

export function methodVisibility(ctx: ShareGate, method: ShareMethod): Visibility {
    return method === 'presigned' ? 'shown' : ctx[method];
}

export type ShareGate = Pick<ShareContext, 'capabilities' | 'people' | 'public'>;

/**
 * Whether this client can give AI apps access at all: they reach storage through an account, so
 * a build without sign-in (desktop) has none, and the server must run MCP. The Connections page's
 * link to the AI apps page asks the same.
 */
export function aiAppsAvailable(features: FeaturesService, server: ServerFeatures): boolean {
    return loginAvailable(features) && server.shown('mcp');
}

/**
 * Whether the AI apps way exists for this connection: the MCP tools work on S3 and Azure, so
 * a connector that signs no links (Zoom, Webex, GitHub, Drive, WebDAV, an archive's contents) has
 * none.
 */
export function aiOffered(ai: boolean | undefined, capabilities: Pick<EffectiveCapabilities, 'share'>,
                          scope: Pick<ConnectionScope, 'connector'>): boolean {
    return !!ai && capabilities.share === 'presigned' && isObjectStorageConnector(scope.connector);
}

/**
 * Whether a menu offers "Use with AI apps…": only on a connection on the account, owned or shared
 * with you. A device connection gets no entry; inside Share… it says why, with a fix.
 */
export function aiEntryOffered(ai: boolean | undefined, capabilities: Pick<EffectiveCapabilities, 'share'>,
                               scope: Pick<ConnectionScope, 'connector' | 'canManageAccess' | 'accountConnection'>): boolean {
    return aiOffered(ai, capabilities, scope) && onAccount(scope);
}

/**
 * The dialog opens on AI apps alone, titled "Use “name” with AI apps", where the other ways have
 * nothing to offer: a connection you don't manage, which has no invites or public links.
 */
export function aiSolo(scope: ConnectionScope): boolean {
    return !scope.canManageAccess;
}

export function aiTitle(items: readonly ExplorerItem[], fallback: string): string {
    const name = items.length === 1 ? items[0].name : fallback;
    return `Use “${name}” with AI apps`;
}

/** The part of the context every Share entry point decides on: the connector, the build and the server. */
export function shareGate(capabilities: Pick<EffectiveCapabilities, 'share'>, server: ServerFeatures): ShareGate {
    return { capabilities, people: server.state('sharing'), public: server.state('publicLinks') };
}

/**
 * Whether the menu, the toolbar and the viewer show Share at all. A file always has its
 * pre-signed link. Folders alone have only invites and public links, which only the owner of an
 * account connection can use: anyone else would open on nothing but refusals.
 */
export function shareOffered(gate: ShareGate, hasFile: boolean, canManageAccess: boolean): boolean {
    const methods = signsLinks(gate) ? SHARE_METHODS.filter(m => methodVisibility(gate, m) === 'shown') : [];
    return (hasFile && methods.includes('presigned')) || (canManageAccess && methods.some(m => m !== 'presigned'));
}

export function shareTitle(items: readonly ExplorerItem[]): string {
    return items.length === 1 ? `Share “${items[0].name}”` : `Share ${items.length} items`;
}

export function usable(states: readonly ShareMethodState[], method: ShareMethod | undefined): boolean {
    return !!method && states.some(s => s.method === method && s.available);
}

export function folderOf(item: ExplorerItem, bucket: string): ExplorerItem {
    const display = item.displayPath.replace(/\/$/, '');
    const parentDisplay = display.includes('/') ? display.slice(0, display.lastIndexOf('/') + 1) : '';
    return {
        id: item.parentId,
        parentId: parentOf(item.parentId),
        name: baseName(item.parentId) || bucket,
        displayPath: parentDisplay,
        isFolder: true,
        extension: '',
    };
}

function commonFolder(items: readonly ExplorerItem[], bucket: string): ExplorerItem | null {
    const parents = new Set(items.map(i => i.parentId));
    return parents.size === 1 ? folderOf(items[0], bucket) : null;
}

/**
 * Why this person cannot invite or publish on this connection, or null when they can. Only the
 * owner of an account connection can: a device connection has no record the backend can read
 * for someone else, and a recipient would be handing on the owner's data.
 */
function ownershipBlock(ctx: ShareContext, doing: string): { reason: string; fix?: ShareFix } | null {
    if (ctx.storageDescriptor.canManageAccess) { return null; }
    const connection = ctx.connection;
    if (connection?.owned === false) {
        const owner = connection.ownerEmail ? `${connection.ownerEmail}, who owns this connection,` : 'the owner of this connection';
        return { reason: `Only ${owner} can ${doing}.` };
    }
    if (connection?.type === ConnectionTypeEnum.local) {
        return {
            // Only S3 connections move: an Azure one is added again, with its secret.
            reason: connection.connector === 'azure'
                ? `This connection is saved on this device. Add it to your account as well to ${doing}.`
                : `This connection is saved on this device. Move it to your account to ${doing}.`,
            fix: { kind: 'connections', label: 'Open Connections' },
        };
    }
    return { reason: `You can't ${doing} on this connection.` };
}

function peopleState(ctx: ShareContext): ShareMethodState {
    const blocked = ownershipBlock(ctx, 'invite people');
    if (blocked) { return { method: 'people', available: false, ...blocked }; }
    const { items } = ctx;
    // No items: the whole connection or one bucket, from the Connections page.
    if (items.length === 0 || (items.length === 1 && items[0].isFolder)) { return { method: 'people', available: true }; }
    const folder = commonFolder(items, ctx.storageDescriptor.rootId);
    if (!folder) {
        return { method: 'people', available: false, reason: 'Invites cover one folder. These items are in different folders.' };
    }
    const what = items.length === 1 ? 'This file is' : `All ${items.length} items are`;
    return {
        method: 'people', available: false,
        reason: `Invites cover a folder. ${what} in “${folder.name}”.`,
        fix: { kind: 'folder', folder, label: `Invite people to “${folder.name}” instead` },
    };
}

function publicState(ctx: ShareContext): ShareMethodState {
    const blocked = ownershipBlock(ctx, 'publish links');
    if (blocked) { return { method: 'public', available: false, ...blocked }; }
    const { items } = ctx;
    if (items.length === 1) { return { method: 'public', available: true }; }
    const folder = commonFolder(items, ctx.storageDescriptor.rootId);
    if (!folder) {
        return { method: 'public', available: false, reason: 'A public link covers one file or folder. These items are in different folders.' };
    }
    return {
        method: 'public', available: false,
        reason: `A public link covers one file or folder. All ${items.length} items are in “${folder.name}”, `
            + 'but a link to the folder also shares everything else in it.',
        fix: { kind: 'folder', folder, label: `Create a public link to “${folder.name}” instead` },
    };
}

function presignedState(ctx: ShareContext): ShareMethodState {
    const files = ctx.items.filter(i => !i.isFolder).length;
    // The server has a way round for a connection on the account (its own links); a device has none.
    if (files > 0 && ctx.connection?.connector === 'azure' && ctx.connection.type === ConnectionTypeEnum.local
        && ctx.connection.auth === 'sas') {
        return {
            method: 'presigned', available: false,
            reason: 'This connection uses a SAS token, which can’t sign a link to one file. The link would have to carry '
                + 'the token itself, and with it everything the token opens. Connect with the account key instead, or '
                + 'add this storage to your account.',
            fix: { kind: 'connections', label: 'Open Connections' },
        };
    }
    if (files > 0) { return { method: 'presigned', available: true }; }
    return {
        method: 'presigned', available: false,
        reason: ctx.items.length === 1
            ? 'Pre-signed links work on files. Open the folder and share a file in it.'
            : 'Pre-signed links work on files, and these are all folders.',
    };
}

/**
 * AI apps: one key or app limited to one folder, bucket or connection of an account S3 or Azure
 * connection, owned or shared with you.
 */
export function aiState(ctx: ShareContext): ShareMethodState {
    const scope = ctx.storageDescriptor;
    if (ctx.connection?.type === ConnectionTypeEnum.local) {
        return {
            method: 'ai', available: false,
            reason: 'This connection is saved on this device, and AI apps reach storage through your account. '
                + (ctx.connection.connector === 'azure' ? 'Add it to your account as well' : 'Move it to your account')
                + ' to use it with AI apps.',
            fix: { kind: 'connections', label: 'Open Connections' },
        };
    }
    const { connection } = ctx;
    if (!onAccount(scope) && connection?.type !== ConnectionTypeEnum.cloud && connection?.owned !== false) {
        return { method: 'ai', available: false, reason: 'You can\'t use AI apps on this connection.' };
    }
    const { items } = ctx;
    // No items: the whole connection or bucket, from the Connections page.
    if (items.length === 0 || (items.length === 1 && items[0].isFolder)) { return { method: 'ai', available: true }; }
    const folder = commonFolder(items, scope.rootId);
    if (!folder) {
        return {
            method: 'ai', available: false,
            reason: 'AI access covers one folder. These items are in different folders. Share their common folder from the breadcrumb.',
        };
    }
    const what = items.length === 1 ? 'This file is' : `All ${items.length} items are`;
    // A file at the top of a bucket lives in the bucket itself: say so, in the reason and on the button.
    const root = rootNoun(scope.connector);
    const kind = folder.id ? 'folder' : root;
    return {
        method: 'ai', available: false,
        reason: `AI apps get a whole folder or ${root}, not single files. ${what} in the ${kind} “${folder.name}”, `
            + 'so the app would reach everything else in it too.',
        fix: { kind: 'ai-folder', folder, label: `Give AI apps the whole ${kind} “${folder.name}”` },
    };
}

export function shareMethods(ctx: ShareContext): ShareMethodState[] {
    const states: ShareMethodState[] = offeredMethods(ctx).map(method =>
        methodVisibility(ctx, method) === 'coming-soon' ? { method, available: false, reason: 'Coming soon.' }
            : method === 'people' ? peopleState(ctx) : method === 'public' ? publicState(ctx) : presignedState(ctx));
    return aiOffered(ctx.ai, ctx.capabilities, ctx.storageDescriptor) ? [...states, aiState(ctx)] : states;
}

/**
 * The way the dialog opens on: the one the item is already shared with, so its owner lands on
 * what they came to change; otherwise Invite people for a folder and Public link for a file,
 * both of which can be stopped later; otherwise the first that works.
 */
export function firstMethod(states: readonly ShareMethodState[], items: readonly ExplorerItem[],
                            existing?: ExistingAccess, asked?: ShareMethod): ShareMethod {
    // An entry point that names a way opens on it, even where it only says why not: that is
    // what the user came for.
    if (asked && states.some(s => s.method === asked)) { return asked; }
    if (existing && existing.publicLinks > 0 && existing.people === 0 && usable(states, 'public')) { return 'public'; }
    if (existing && existing.people > 0 && usable(states, 'people')) { return 'people'; }
    // AI apps only for a key limited to exactly this place: one on a folder above or inside
    // it is not what this dialog was opened to change.
    if (existing?.aiExact && !existing.publicLinks && usable(states, 'ai')) { return 'ai'; }
    const preferred: ShareMethod[] = items.length === 1 && items[0].isFolder
        ? ['people', 'public', 'presigned']
        : items.length === 1 ? ['public', 'presigned', 'people'] : ['presigned', 'public', 'people'];
    // Nothing works: a file opens on its link, the one way a device connection could have had.
    const fallback = items.some(i => !i.isFolder) ? states.find(s => s.method === 'presigned') : undefined;
    return preferred.find(m => usable(states, m)) ?? (fallback ?? states[0])?.method ?? 'presigned';
}
