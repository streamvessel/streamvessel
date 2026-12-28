import { ACCESS_NAMES, CUSTOM_ACCESS_NAME, UPLOAD_ONLY_NAME } from '../../access-names';
import { levelCovers, strongerLevel } from '../../../storage-manager/common/access-level';
import { AccessLevel } from '../../../storage-manager/service/dto/connection-share';
import { FilePermission, McpAutomationPermission, McpScope, McpToken } from '../dto/McpToken';

/**
 * A key's file permissions: four that stand alone, none including another (
 * `backend/docs/design-notes/mcp-server.md` § File permissions). The presets tick several; only the set
 * is ever sent or stored.
 */
export interface FilePermissionOption {
    value: FilePermission;
    label: string;
    /** What it allows, in one plain sentence. */
    sentence: string;
}

/** In the order the server declares them, which is also the order every list shows them in. */
export const FILE_PERMISSION_OPTIONS: readonly FilePermissionOption[] = [
    { value: 'LIST', label: 'List files', sentence: 'See names, sizes and dates, search by name, and total a folder.' },
    { value: 'OPEN', label: 'Open files', sentence: 'Read what is in a file and its details, and make download links.' },
    { value: 'WRITE', label: 'Write files', sentence: 'Add new files. On its own it never replaces a file that is already there.' },
    {
        value: 'REPLACE_AND_DELETE', label: 'Replace and delete',
        sentence: 'Delete files. With Write files, also overwrite files, and with Open files too, edit their details.'
    },
];

/** All four, in declaration order. */
export const ALL_FILE_PERMISSIONS: readonly FilePermission[] = FILE_PERMISSION_OPTIONS.map(option => option.value);

export type FilePermissionPresetId = 'read-only' | 'write-only' | 'read-and-write' | 'full';

export interface FilePermissionPreset {
    id: FilePermissionPresetId;
    label: string;
    permissions: readonly FilePermission[];
}

/** Buttons only: each ticks a set, and "Choose yourself" shows the four switches. */
export const FILE_PERMISSION_PRESETS: readonly FilePermissionPreset[] = [
    { id: 'read-only', label: ACCESS_NAMES.READ, permissions: ['LIST', 'OPEN'] },
    { id: 'read-and-write', label: ACCESS_NAMES.WRITE, permissions: ['LIST', 'OPEN', 'WRITE'] },
    { id: 'full', label: ACCESS_NAMES.FULL, permissions: ['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE'] },
    { id: 'write-only', label: UPLOAD_ONLY_NAME, permissions: ['WRITE'] },
];

/** A key's access by name: the preset its permissions match, else Custom. */
export function accessNameOf(token: Pick<McpToken, 'filePermissions' | 'scope'>): string {
    const preset = presetOf(filePermissionsOf(token));
    return FILE_PERMISSION_PRESETS.find(p => p.id === preset)?.label ?? CUSTOM_ACCESS_NAME;
}

/** The set in declaration order, without repeats, so two sets compare as arrays. */
export function sortedPermissions(permissions: readonly FilePermission[]): FilePermission[] {
    return ALL_FILE_PERMISSIONS.filter(permission => permissions.includes(permission));
}

function samePermissions(a: readonly FilePermission[], b: readonly FilePermission[]): boolean {
    const left = sortedPermissions(a);
    const right = sortedPermissions(b);
    return left.length === right.length && left.every((permission, index) => permission === right[index]);
}

/** The preset that ticks exactly this set, or null for a set chosen by hand. */
export function presetOf(permissions: readonly FilePermission[]): FilePermissionPresetId | null {
    return FILE_PERMISSION_PRESETS.find(preset => samePermissions(preset.permissions, permissions))?.id ?? null;
}

/** What each old tier stands for: the server still answers it, and still accepts it as a shorthand. */
const TIER_PERMISSIONS: Record<McpScope, readonly FilePermission[]> = {
    READ: ['LIST', 'OPEN'],
    WRITE: ['LIST', 'OPEN', 'WRITE'],
    FULL: ['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE'],
};

/** What a key may do with files. A backend from before the file permissions sends only `scope`. */
export function filePermissionsOf(token: Pick<McpToken, 'filePermissions' | 'scope'>): FilePermission[] {
    if (token.filePermissions?.length) return sortedPermissions(token.filePermissions);
    return token.scope ? [...TIER_PERMISSIONS[token.scope]] : [];
}

/** The options a key holds, in declaration order: what the token lists show and say. */
export function heldFilePermissionOptions(token: Pick<McpToken, 'filePermissions' | 'scope'>): FilePermissionOption[] {
    const held = filePermissionsOf(token);
    return FILE_PERMISSION_OPTIONS.filter(option => held.includes(option.value));
}

/** Writes new files but may not replace one: what the upload-link caveat is about. */
export function writesWithoutReplacing(permissions: readonly FilePermission[]): boolean {
    return permissions.includes('WRITE') && !permissions.includes('REPLACE_AND_DELETE');
}

/**
 * A one-line note for a set that works but is unlikely to be what the user meant; null otherwise.
 * Such a set is still allowed.
 */
export function unusualSetNote(permissions: readonly FilePermission[], credential: 'token' | 'app' = 'token'): string | null {
    const has = (permission: FilePermission) => permissions.includes(permission);
    if (has('REPLACE_AND_DELETE') && !has('LIST')) {
        return `Without List files the ${credential} can delete only files whose exact names it already knows.`;
    }
    if (has('OPEN') && !has('LIST')) {
        return `Without List files the ${credential} can open only files whose exact names it already knows.`;
    }
    return null;
}

/** An automation lists a folder and sends a link to each new file, so its key needs both. */
export function mayWatchFolders(permissions: readonly FilePermission[]): boolean {
    return permissions.includes('LIST') && permissions.includes('OPEN');
}

/** The OAuth scope that asks for one permission alone. */
export const OAUTH_FILE_SCOPE: Record<FilePermission, string> = {
    LIST: 'files:list', OPEN: 'files:read', WRITE: 'files:write', REPLACE_AND_DELETE: 'files:delete'
};

const OAUTH_SHORTHAND: Record<string, McpScope> = { 'mcp:read': 'READ', 'mcp:write': 'WRITE', 'mcp:full': 'FULL' };

/**
 * The permissions a consent request offers: the `files:` scopes the server lists, which are the ceiling
 * the client asked for. The user may keep fewer, never more. A server from before the file
 * permissions lists only `mcp:` tiers; their union is the ceiling then.
 */
export function offeredFilePermissions(scope: string | null | undefined): FilePermission[] {
    const requested = (scope ?? '').split(/\s+/).filter(Boolean);
    const files = ALL_FILE_PERMISSIONS.filter(permission => requested.includes(OAUTH_FILE_SCOPE[permission]));
    if (files.length) return files;
    const union = requested.flatMap(name => OAUTH_SHORTHAND[name] ? TIER_PERMISSIONS[OAUTH_SHORTHAND[name]] : []);
    return sortedPermissions(union);
}

/** An app token's automation choices: it always has one, so there is no "Nothing". */
export const APP_TOKEN_AUTOMATION_OPTIONS: { label: string; value: McpAutomationPermission }[] = [
    { label: 'See them', value: 'VIEW' },
    { label: 'See and manage them', value: 'MANAGE' },
];

/** An agent's automation choices, on the token dialog and the OAuth consent page. */
export const AGENT_AUTOMATION_OPTIONS: { label: string; value: McpAutomationPermission }[] = [
    { label: 'Nothing', value: 'NONE' },
    ...APP_TOKEN_AUTOMATION_OPTIONS,
];

/** How the consent form names each automations permission to the server. */
export const OAUTH_AUTOMATIONS: Record<McpAutomationPermission, string> = { NONE: 'none', VIEW: 'view', MANAGE: 'manage' };

/** The share level each key permission needs to work on a connection shared with the user. */
const SHARE_LEVEL_NEEDED: Record<FilePermission, AccessLevel> = {
    LIST: 'READ', OPEN: 'READ', WRITE: 'WRITE_ONLY', REPLACE_AND_DELETE: 'FULL',
};

/**
 * The smallest share level under which every permission the key holds works: Read only lists and
 * opens, Upload only adds, Read and write does both and replaces, Full deletes.
 */
export function shareLevelNeeded(permissions: readonly FilePermission[]): AccessLevel {
    const needed = permissions.map(permission => SHARE_LEVEL_NEEDED[permission]);
    return needed.length ? needed.reduce(strongerLevel) : 'READ';
}

/** Whether at least one of the permissions works on a share at that level. */
export function anyPermissionWorksAt(permissions: readonly FilePermission[], level: AccessLevel): boolean {
    return permissions.some(permission => levelCovers(level, SHARE_LEVEL_NEEDED[permission]));
}
