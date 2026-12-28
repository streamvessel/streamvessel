import { canWrite, denialReason } from '../access-level';
import { ConnectionScope } from '../connection-scope';
import { PaneDestination } from './action-target';
import { PaneChoice } from './pane-transfer.service';
import { commandShortcut } from './shortcuts';

export type PaneTransferAction = 'copyToPane' | 'moveToPane';

/**
 * The panes other than `fromId` that can take a transfer, in pane order, and the one to preselect:
 * the nearest to the right that accepts it, else the nearest to the left, else the nearest of any.
 */
export function paneChoices(
    action: PaneTransferAction,
    source: ConnectionScope,
    fromId: string,
    panes: readonly { id: string; destination: PaneDestination | null }[],
): { choices: PaneChoice[]; preselected: string | null } {
    const from = panes.findIndex(pane => pane.id === fromId);
    const distance = (index: number) => index > from ? index - from : panes.length + from - index;
    const listed = panes.flatMap((pane, index) => index === from || !pane.destination ? [] : [{
        distance: distance(index),
        choice: { paneId: pane.id, destination: pane.destination, refusal: refusalFor(action, source, pane.destination) },
    }]);
    const best = [...listed].sort((a, b) =>
        Number(!!a.choice.refusal) - Number(!!b.choice.refusal) || a.distance - b.distance)[0];
    return { choices: listed.map(({ choice }) => choice), preselected: best?.choice.paneId ?? null };
}

function refusalFor(action: PaneTransferAction, source: ConnectionScope, destination: PaneDestination): string | null {
    if (destination.readOnlyReason) {
        return destination.readOnlyReason;
    }
    if (!canWrite(destination.level)) {
        return denialReason(destination.level, { name: 'this folder' });
    }
    if (action === 'moveToPane' && destination.storageDescriptor.connectionId !== source.connectionId) {
        return commandShortcut('moveToPane').refusals.otherConnection;
    }
    return null;
}
