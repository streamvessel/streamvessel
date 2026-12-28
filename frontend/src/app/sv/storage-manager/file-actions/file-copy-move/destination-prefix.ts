import { addTrailingSlashIfStringIsNotEmpty, removePrefixFromFilepath } from '../../common/key-path';
import { ExplorerItem, folderPath } from '../../common/explorer-item';

/**
 * The trailing-slashed folder a transfer lands in. Callers supply an absolute id;
 * the slash is what both transfer-guard rules depend on, so normalising it here is
 * what stops the clipboard's refusal check and the transfer itself disagreeing.
 */
export function absoluteDestinationPrefix(prefix: string): string {
    return addTrailingSlashIfStringIsNotEmpty(prefix);
}

/**
 * Where an object from the folder `item` lands under `folder` (trailing-slashed) when the folder
 * takes the name `name`. The transfer writes here and the preflight checks here, so the two cannot
 * disagree about a key.
 *
 * The last segment of an id is not always a name -- a GitHub release is addressed by a number --
 * so the folder lands under what the user was reading. A root has no name segment in its keys
 * and keeps none at the destination.
 */
export function folderObjectDestination(folder: string, item: ExplorerItem, name: string, objectKey: string): string {
    const prefix = folderPath(item);
    return prefix && name && objectKey.startsWith(prefix)
        ? folder + name + objectKey.slice(prefix.length)
        : folder + removePrefixFromFilepath(objectKey, prefix);
}
