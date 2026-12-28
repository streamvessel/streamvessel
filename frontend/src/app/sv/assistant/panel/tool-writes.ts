import { AssistantWrite } from '../../storage-manager/file-actions/assistant-changes.service';

type Args = Record<string, unknown>;

const text = (value: unknown): string => typeof value === 'string' ? value : '';

function write(args: Args, bucket: string, key: string, removed = false): AssistantWrite {
    return { connectionId: text(args['connectionId']), bucket: text(args[bucket]), key: text(args[key]), ...(removed ? { removed } : {}) };
}

/** Where a tool call writes, for the explorer to list again; null for a tool that writes nothing on screen. */
export function writesOf(name: string | undefined, args: Args | undefined): AssistantWrite[] | null {
    if (!args) return null;
    switch (name) {
        case 'write_object':
        case 'set_object_metadata':
        case 'set_storage_class':
            return [write(args, 'bucket', 'key')];
        case 'delete_object':
            return [write(args, 'bucket', 'key', true)];
        case 'delete_objects':
            return (Array.isArray(args['keys']) ? args['keys'] : [])
                .map(key => ({ connectionId: text(args['connectionId']), bucket: text(args['bucket']), key: text(key), removed: true }));
        case 'delete_prefix':
            return [write(args, 'bucket', 'keyPrefix', true)];
        case 'copy_object':
        case 'copy_prefix':
            return [write(args, 'destinationBucket', name === 'copy_object' ? 'destinationKey' : 'destinationPrefix')];
        case 'move_object':
            return [write(args, 'destinationBucket', 'destinationKey'), write(args, 'sourceBucket', 'sourceKey', true)];
        case 'move_prefix':
            return [write(args, 'destinationBucket', 'destinationPrefix'), write(args, 'sourceBucket', 'sourcePrefix', true)];
        default:
            return null;
    }
}
