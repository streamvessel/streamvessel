import { toolDoing, toolDone, toolNotDone, toolPlaces, toolSubject } from './tool-words';
import { writesOf } from './tool-writes';
import { PlacePart } from './places/place';

describe('tool words', () => {
    it('says what a tool does in the user\'s words', () => {
        expect(toolDoing('list_objects')).toBe('Listing files');
        expect(toolDoing('delete_prefix')).toBe('Deleting the folder');
        expect(toolDoing('something_new')).toBe('Using something_new');
    });

    it('names what it works on', () => {
        expect(toolSubject({ connectionId: 'c', key: 'a/b.txt' })).toBe('a/b.txt');
        expect(toolSubject({ prefix: 'logs/' })).toBe('logs/');
        expect(toolSubject({ keys: ['a', 'b', 'c'] })).toBe('3 files');
        expect(toolSubject({ connectionId: 'c', bucket: 'media', keyPrefix: 'old-logs/' })).toBe('old-logs/');
        expect(toolSubject({})).toBe('');
    });

    it('says where a tool wrote, for the explorer to list again', () => {
        expect(writesOf('delete_prefix', { connectionId: 'c', bucket: 'media', keyPrefix: 'old-logs/' }))
            .toEqual([{ connectionId: 'c', bucket: 'media', key: 'old-logs/', removed: true }]);
        expect(writesOf('move_object', {
            connectionId: 'c', sourceBucket: 'a', sourceKey: 'x/1.txt', destinationBucket: 'b', destinationKey: 'y/1.txt',
        })).toEqual([
            { connectionId: 'c', bucket: 'b', key: 'y/1.txt' },
            { connectionId: 'c', bucket: 'a', key: 'x/1.txt', removed: true },
        ]);
        expect(writesOf('delete_objects', { connectionId: 'c', bucket: 'media', keys: ['a.txt', 'b/c.txt'] })).toEqual([
            { connectionId: 'c', bucket: 'media', key: 'a.txt', removed: true },
            { connectionId: 'c', bucket: 'media', key: 'b/c.txt', removed: true },
        ]);
        expect(writesOf('list_objects', { connectionId: 'c', bucket: 'media' })).toBeNull();
    });

    it('names a storage class change, and lists its file again once done', () => {
        expect(toolDoing('set_storage_class')).toBe('Changing the storage class of');
        expect(toolNotDone('set_storage_class')).toBe('Not changed');
        expect(toolDone('get_storage_class')).toBe('Read the storage class of');
        expect(shown(toolPlaces('set_storage_class', { connectionId: 'c', bucket: 'media', key: 'a.mp4', storageClass: 'STANDARD_IA' })))
            .toContain('a.mp4');
        expect(writesOf('set_storage_class', { connectionId: 'c', bucket: 'media', key: 'a.mp4', storageClass: 'STANDARD_IA' }))
            .toEqual([{ connectionId: 'c', bucket: 'media', key: 'a.mp4' }]);
    });

    const shown = (parts: PlacePart[]) => parts.map(part => typeof part === 'string' ? part : `[${part.label}→${part.place.bucket}:${part.place.path}]`).join('');

    it('names each place a tool works on as a link, from its own arguments', () => {
        expect(shown(toolPlaces('list_objects', { connectionId: 'c', bucket: 'media', prefix: 'reports/2025/' })))
            .toBe('[reports/2025/→media:reports/2025/] in [media→media:]');
        expect(shown(toolPlaces('list_objects', { connectionId: 'c', bucket: 'media' }))).toBe('[media→media:]');
        expect(shown(toolPlaces('read_object', { connectionId: 'c', bucket: 'media', key: 'a/b.txt' })))
            .toBe('[a/b.txt→media:a/b.txt] in [media→media:]');
        expect(shown(toolPlaces('delete_objects', { connectionId: 'c', bucket: 'media', keys: ['x/a', 'x/b'] })))
            .toBe('[2 files→media:x/] in [media→media:]');
        expect(shown(toolPlaces('move_object', {
            connectionId: 'c', sourceBucket: 'media', sourceKey: 'a.txt', destinationBucket: 'media', destinationKey: 'old/a.txt',
        }))).toBe('[a.txt→media:a.txt] to [old/a.txt→media:old/a.txt] in [media→media:]');
        expect(shown(toolPlaces('copy_prefix', {
            connectionId: 'c', sourceBucket: 'media', sourcePrefix: 'r/', destinationBucket: 'backup', destinationPrefix: '',
        }))).toBe('[r/→media:r/] in [media→media:] to [backup→backup:]');
        expect(shown(toolPlaces('find_objects', { connectionId: 'c', bucket: 'media', glob: '*.csv' }))).toBe('*.csv under [media→media:]');
    });

    it('names no place without a connection and bucket', () => {
        expect(toolPlaces('read_object', { key: 'a.txt' })).toEqual(['a.txt']);
        expect(toolPlaces('list_connections', {})).toEqual([]);
    });

    it('says what a tool did once done, and what a refused write did not do', () => {
        expect(toolDone('move_prefix')).toBe('Moved the folder');
        expect(toolDone('mystery')).toBe('Used mystery');
        expect(toolNotDone('move_prefix')).toBe('Not moved');
        expect(toolNotDone('mystery')).toBe('Not done');
    });
});
