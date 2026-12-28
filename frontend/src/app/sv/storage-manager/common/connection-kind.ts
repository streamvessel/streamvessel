import { Connection, ConnectionTypeEnum, userConnections } from '../service/dto/connection';
import { connectionTypeOf } from '../connectors/connection-types';

/** How a connection is held, in one word, or '' for one stored on this device.
 *  Shared beats Cloud: a shared connection is in the account too. */
export function connectionKindChip(connection: Connection): string {
    if (connection.owned === false) {
        return 'Shared';
    }
    return connection.type === ConnectionTypeEnum.cloud ? 'Cloud' : '';
}

/** Whether a list is worth marking: only when it holds more than one kind. */
export function marksConnectionKinds(connections: readonly Connection[] | null | undefined): boolean {
    return holdsMoreThanOne(connections, connectionKindChip);
}

export function connectionTypeChip(connection: Connection): string {
    return connectionTypeOf(connection).tag;
}

export function marksConnectionTypes(connections: readonly Connection[] | null | undefined): boolean {
    return holdsMoreThanOne(connections, connectionTypeChip);
}

/** Built-in connections (This PC) name themselves, so they never make the user's own need a chip. */
function holdsMoreThanOne(connections: readonly Connection[] | null | undefined,
                          chip: (c: Connection) => string): boolean {
    return new Set(userConnections(connections ?? []).map(chip)).size > 1;
}
