import { parentOf } from '../../../storage-manager/common/explorer-item';
import { baseName } from '../../../storage-manager/common/file-types';

/**
 * A place the assistant names: a bucket of a connection, and in it a folder (ending in "/"), a
 * file's key, or "" for the bucket's root. Following one only shows it: the folder opens, a file is
 * selected in its folder, and the eye we draw beside a file opens it to read, as a double-click
 * would. Nothing about it changes the files, so a link a prompt injection planted can at worst show
 * the wrong folder or file. The link carries no more than these three values; whether to view is
 * which control the user pressed, never a parameter.
 */
export interface Place {
    connectionId: string;
    bucket: string;
    path: string;
    /**
     * Set by our own code, never read from a link: the path is a tool's prefix argument, which may
     * end mid-name (`logs/2025-`). It shows the folder it sits in, as an item it would not be found.
     */
    prefix?: true;
}

/** A place as a link shows it. */
export interface PlaceLink {
    place: Place;
    label: string;
}

/** What a line shows: text, and the places in it as links. */
export type PlacePart = string | PlaceLink;

export const PLACE_SCHEME = 'sv:place';

/** The folder a place opens: a file's own folder, a folder itself, the root as "". */
export function placeFolder(place: Place): string {
    return !place.path || place.path.endsWith('/') ? place.path : parentOf(place.path);
}

/** The folder several keys share, or the root. */
export function commonFolder(keys: readonly string[]): string {
    const folders = keys.map(parentOf);
    return folders.every(folder => folder === folders[0]) ? folders[0] ?? '' : '';
}

/**
 * Whether a place names a file, as far as the link says: a key without its slash. A folder written
 * without one reads as a file here; the pane finds out which it is when it shows it.
 */
export function placeIsFile(place: Place): boolean {
    return !place.prefix && !!place.path && !place.path.endsWith('/');
}

/** A file's own name, from its key: what the eye's label names, never the link's text. */
export function placeName(place: Place): string {
    return baseName(place.path) || place.bucket;
}

/** The eye's accessible name. */
export function placeViewLabel(place: Place): string {
    return `Open ${placeName(place)}`;
}

export function placeViewTitle(place: Place): string {
    return `${placeViewLabel(place)} (Shift-click: in a new pane)`;
}

/** A folder or file as the user reads it: its path, or the bucket at its root. */
export function placeLabel(place: Place): string {
    return place.path || place.bucket;
}

export function placeTitle(place: Place): string {
    return `${placeIsFile(place) ? 'Show' : 'Open'} ${place.bucket}${place.path ? ` › ${place.path}` : ''} in the explorer (Shift-click: in a new pane)`;
}

export function link(place: Place | null, label = place ? placeLabel(place) : ''): PlacePart {
    return place ? { place, label } : label;
}

/** A link to a tool's prefix argument in a connection's bucket: it shows the folder the prefix is in. */
export function prefixLink(at: { connectionId: string; bucket: string }, path: string, label?: string): PlacePart {
    return link({ connectionId: at.connectionId, bucket: at.bucket, path, ...(path ? { prefix: true as const } : {}) }, label);
}

/** A link to `path` in a connection's bucket; the bucket's root when `path` is empty. */
export function placeLink(at: { connectionId: string; bucket: string }, path: string, label?: string): PlacePart {
    return link({ connectionId: at.connectionId, bucket: at.bucket, path }, label);
}

/**
 * `sv:place?c=<connectionId>&b=<bucket>&p=<path>`, as the server's prompt asks the model to write it.
 * Only these three parameters are read; anything else makes it no place, as does a
 * connection or bucket that is missing, or a path that climbs.
 */
export function parsePlaceHref(href: string): Place | null {
    if (!href.startsWith(`${PLACE_SCHEME}?`)) return null;
    const values = new Map<string, string>();
    for (const pair of href.slice(PLACE_SCHEME.length + 1).split('&')) {
        if (!pair) continue;
        const at = pair.indexOf('=');
        const name = at < 0 ? pair : pair.slice(0, at);
        if (!['c', 'b', 'p'].includes(name) || values.has(name)) return null;
        try {
            // Percent-decoding alone: a "+" in a key is a "+", not a space as in a form.
            values.set(name, decodeURIComponent(at < 0 ? '' : pair.slice(at + 1)));
        } catch {
            return null;
        }
    }
    const connectionId = values.get('c') ?? '';
    const bucket = values.get('b') ?? '';
    const path = values.get('p') ?? '';
    if (!/^[A-Za-z0-9-]{1,64}$/.test(connectionId) || !bucket || /[/\s]/.test(bucket)) return null;
    if (path.startsWith('/') || path.split('/').some(segment => segment === '..')) return null;
    return { connectionId, bucket, path };
}

const encode = (value: string) => encodeURIComponent(value).replace(/%2F/g, '/');

/** The canonical href of a place: what a parsed link is drawn with, never the text it came in. */
export function placeHref(place: Place): string {
    return `${PLACE_SCHEME}?c=${encode(place.connectionId)}&b=${encode(place.bucket)}&p=${encode(place.path)}`;
}
