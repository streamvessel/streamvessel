import { levelCovers, levelLabel } from '../common/access-level';
import { AccessLevel, SharedScope } from '../service/dto/connection-share';
import { AiPlace } from './ai-place';

const CAN: Record<AccessLevel, string> = {
    READ: 'list and open files',
    WRITE_ONLY: 'add new files',
    WRITE: 'list, open, add and replace files',
    FULL: 'do everything',
};

/**
 * What to say where a connection shared with you allows less than the access chosen for the app.
 * Key creation does not check the level against the share; the cap applies when the key is used,
 * so the panel warns rather than refusing. `floor` is `sharedFloor` for the place: with
 * `partial`, a folder inside it is held at more, and the first such grant is named.
 */
export function aiSharedWarning(floor: { level: AccessLevel | 'NONE'; partial: boolean }, grants: readonly SharedScope[],
                                place: AiPlace, needed: AccessLevel, ownerEmail?: string): string | null {
    const owner = ownerEmail ?? 'The owner';
    if (floor.level === 'NONE') {
        return `${owner} hasn’t shared this place with you, so the app could do nothing here.`;
    }
    if (levelCovers(floor.level, needed)) { return null; }
    const level = floor.level;
    const stronger = floor.partial
        ? grants.find(grant => !levelCovers(level, grant.permission) && grant.bucket === place.bucket
            && grant.keyPrefix.startsWith(place.keyPrefix ?? ''))
        : undefined;
    const except = stronger
        ? `, except in ${stronger.keyPrefix || stronger.bucket}, which you hold as ${levelLabel(stronger.permission)}`
        : '';
    return `${owner} shared this with you as ${levelLabel(level)}. Here the app can only ${CAN[level]}${except}.`;
}

/**
 * Whether a preset needing `needed` can ever work here. A floor held at more in a folder inside
 * (`partial`) still lets it work there, so only a uniform floor, or no grant at all, turns it off.
 */
export function levelAllowed(floor: { level: AccessLevel | 'NONE'; partial: boolean }, needed: AccessLevel): boolean {
    if (floor.level === 'NONE' || floor.partial) { return true; }
    return levelCovers(floor.level, needed);
}

/** Why the presets above the share are off. */
export function aiSharedLimit(floor: { level: AccessLevel | 'NONE'; partial: boolean }, ownerEmail?: string): string | null {
    if (floor.level === 'NONE') { return null; }
    const owner = ownerEmail ?? 'The owner';
    return `${owner} shared this with you as ${levelLabel(floor.level)}, so an app can only ${CAN[floor.level]} here.`;
}
