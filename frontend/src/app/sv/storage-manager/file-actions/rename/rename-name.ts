import { ConnectionScope, toRelativeKey } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { getFileExtension } from '../../common/key-path';
import { DEFAULT_CONNECTOR } from '../../connectors/connector-id';

export const MAX_S3_KEY_BYTES = 1024;

export interface NameCheck {
    ok: boolean;
    /** '' when there is nothing to say, which includes an unchanged name. */
    message: string;
}

const encoder = new TextEncoder();

export function renamedId(item: ExplorerItem, name: string): string {
    return item.parentId + name + (item.isFolder ? '/' : '');
}

export function renamedItem(sd: ConnectionScope, item: ExplorerItem, name: string): ExplorerItem {
    const id = renamedId(item, name);
    return {
        ...item,
        id,
        name,
        displayPath: toRelativeKey(sd, id),
        extension: item.isFolder ? '' : getFileExtension(name),
    };
}

export function checkNewName(name: string, item: ExplorerItem, limitKeyBytes: boolean): NameCheck {
    const shape = checkNameShape(name);
    if (!shape.ok) { return shape; }
    if (name === item.name) { return refused(''); }
    return checkKeyLength(renamedId(item, name), limitKeyBytes);
}

/** What any one name must be, wherever it goes: rename and create folder both ask it. */
export function checkNameShape(name: string): NameCheck {
    if (name === '') { return refused('Enter a name.'); }
    if (name.trim() !== name) { return refused('A name cannot start or end with a space.'); }
    if (name.includes('/')) { return refused('A name cannot contain /.'); }
    if (name === '.' || name === '..') { return refused('A name cannot be . or ..'); }
    return { ok: true, message: '' };
}

/** Whether names here make S3 keys, which S3 caps at 1024 bytes. */
export function limitsKeyBytes(scope: ConnectionScope): boolean {
    return (scope.connector ?? DEFAULT_CONNECTOR) === 's3';
}

export function checkKeyLength(id: string, limitKeyBytes: boolean): NameCheck {
    return limitKeyBytes && encoder.encode(id).length > MAX_S3_KEY_BYTES
        ? refused('That name makes the path longer than S3 allows.')
        : { ok: true, message: '' };
}

export function selectionEnd(name: string, isFolder: boolean): number {
    const dot = isFolder ? -1 : name.lastIndexOf('.');
    return dot > 0 ? dot : name.length;
}

function refused(message: string): NameCheck {
    return { ok: false, message };
}
