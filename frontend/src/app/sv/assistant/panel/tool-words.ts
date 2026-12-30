import { commonFolder, link, Place, PlacePart, placeLink } from './places/place';

function filesCount(count: number): string {
    return count === 1 ? '1 file' : `${count.toLocaleString()} files`;
}

/**
 * How a tool call reads in the chat, in the user's words: while it runs, once done, and (for a
 * write) when it did not run.
 */
const TOOL_WORDS: Record<string, { doing: string; done: string; notDone?: string }> = {
    list_connections: { doing: 'Looking at your connections', done: 'Looked at your connections' },
    list_buckets: { doing: 'Listing buckets', done: 'Listed buckets' },
    list_objects: { doing: 'Listing files', done: 'Listed files' },
    find_objects: { doing: 'Searching', done: 'Searched' },
    stat_prefix: { doing: 'Counting files', done: 'Counted files' },
    get_object_metadata: { doing: 'Reading the details of', done: 'Read the details of' },
    get_storage_class: { doing: 'Reading the storage class of', done: 'Read the storage class of' },
    read_object: { doing: 'Reading', done: 'Read' },
    measure_bucket: { doing: 'Measuring the bucket', done: 'Measured the bucket' },
    list_multipart_uploads: { doing: 'Looking for unfinished uploads', done: 'Looked for unfinished uploads' },
    write_object: { doing: 'Writing', done: 'Wrote', notDone: 'Not written' },
    copy_object: { doing: 'Copying', done: 'Copied', notDone: 'Not copied' },
    copy_prefix: { doing: 'Copying the folder', done: 'Copied the folder', notDone: 'Not copied' },
    move_object: { doing: 'Moving', done: 'Moved', notDone: 'Not moved' },
    move_prefix: { doing: 'Moving the folder', done: 'Moved the folder', notDone: 'Not moved' },
    delete_object: { doing: 'Deleting', done: 'Deleted', notDone: 'Not deleted' },
    delete_objects: { doing: 'Deleting', done: 'Deleted', notDone: 'Not deleted' },
    delete_prefix: { doing: 'Deleting the folder', done: 'Deleted the folder', notDone: 'Not deleted' },
    set_object_metadata: { doing: 'Changing the metadata of', done: 'Changed the metadata of', notDone: 'Not changed' },
    set_storage_class: { doing: 'Changing the storage class of', done: 'Changed the storage class of', notDone: 'Not changed' },
    abort_multipart_upload: { doing: 'Discarding an unfinished upload', done: 'Discarded an unfinished upload', notDone: 'Not discarded' },
    abort_unfinished_uploads: { doing: 'Discarding unfinished uploads', done: 'Discarded unfinished uploads', notDone: 'Not discarded' },
};

const wordsOf = (name: string | undefined) => (name ? TOOL_WORDS[name] : undefined);

export function toolDone(name: string | undefined): string {
    return wordsOf(name)?.done ?? `Used ${name ?? 'a tool'}`;
}

/** What a write that did not run did not do: "Not moved". */
export function toolNotDone(name: string | undefined): string {
    return wordsOf(name)?.notDone ?? 'Not done';
}

/** The argument a row names: the file, folder or search it works on. */
const NAMED_ARGUMENTS = ['key', 'sourceKey', 'keyPrefix', 'prefix', 'sourcePrefix', 'query', 'pattern', 'bucket'];

export function toolDoing(name: string | undefined): string {
    return wordsOf(name)?.doing ?? `Using ${name ?? 'a tool'}`;
}

export function toolSubject(args: Record<string, unknown> | undefined): string {
    if (!args) return '';
    for (const name of NAMED_ARGUMENTS) {
        const value = args[name];
        if (typeof value === 'string' && value) return value;
    }
    const keys = args['keys'];
    if (Array.isArray(keys) && keys.length) {
        return keys.length === 1 ? String(keys[0]) : filesCount(keys.length);
    }
    return '';
}

type Args = Record<string, unknown>;

const text = (value: unknown): string => typeof value === 'string' ? value : '';

function at(args: Args, bucketArg: string, path: string): Place | null {
    const connectionId = text(args['connectionId']);
    const bucket = text(args[bucketArg]);
    return connectionId && bucket ? { connectionId, bucket, path } : null;
}

/** "reports/2025/ in media", each a link; the bucket alone at its root. */
function where(place: Place | null, path: string): PlacePart[] {
    if (!place) return path ? [path] : [];
    const root = placeLink(place, '');
    return place.path ? [link(place), ' in ', root] : [root];
}

/**
 * What a row names, with each place a link that opens it: the folder or file it works on, and for
 * a copy or move both ends. Arguments without a connection and bucket name no place, only text.
 */
export function toolPlaces(name: string | undefined, args: Args | undefined): PlacePart[] {
    if (!args) return [];
    // A prefix argument names where to look, which may end mid-name: shown as the folder it is in.
    const source = (bucketArg: string, pathArg: string, prefix = false) => {
        const path = text(args[pathArg]);
        const place = at(args, bucketArg, path);
        return where(place && prefix && path ? { ...place, prefix: true } : place, path);
    };
    switch (name) {
        case 'list_objects':
        case 'stat_prefix':
        case 'measure_bucket':
        case 'list_multipart_uploads':
            return source('bucket', 'prefix', true);
        case 'find_objects': {
            const pattern = text(args['glob']) || text(args['regex']);
            return [...(pattern ? [`${pattern} under `] : []), ...source('bucket', 'prefix', true)];
        }
        case 'read_object':
        case 'get_object_metadata':
        case 'get_storage_class':
        case 'write_object':
        case 'delete_object':
        case 'set_object_metadata':
        case 'set_storage_class':
        case 'abort_multipart_upload':
            return source('bucket', 'key');
        case 'delete_prefix':
            return source('bucket', 'keyPrefix', true);
        case 'delete_objects': {
            const keys = (Array.isArray(args['keys']) ? args['keys'] : []).map(text);
            if (keys.length === 1) return where(at(args, 'bucket', keys[0]), keys[0]);
            const place = at(args, 'bucket', commonFolder(keys));
            return place ? [link(place, filesCount(keys.length)), ' in ', placeLink(place, '')] : [filesCount(keys.length)];
        }
        case 'copy_object':
        case 'move_object':
        case 'copy_prefix':
        case 'move_prefix': {
            const single = name.endsWith('_object');
            const fromPath = text(args[single ? 'sourceKey' : 'sourcePrefix']);
            const toPath = text(args[single ? 'destinationKey' : 'destinationPrefix']);
            const asPrefix = (place: Place | null, path: string) => place && !single && path ? { ...place, prefix: true as const } : place;
            const from = asPrefix(at(args, 'sourceBucket', fromPath), fromPath);
            const to = asPrefix(at(args, 'destinationBucket', toPath), toPath);
            if (!from || !to) return [toolSubject(args)];
            const sameBucket = from.bucket === to.bucket;
            const fromParts = sameBucket && from.path ? [link(from)] : where(from, from.path);
            return [...fromParts, ' to ', ...where(to, to.path)];
        }
        default: {
            const subject = toolSubject(args);
            return subject ? [subject] : [];
        }
    }
}
