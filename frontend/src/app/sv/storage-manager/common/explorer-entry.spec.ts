import { S3Object } from '../service/dto/s3-object';
import { ConnectionScope } from './connection-scope';
import { fileEntry, folderEntry } from './explorer-entry';

const SCOPED: ConnectionScope = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' };

describe('explorer-entry', () => {

    it('builds a file inside a folder', () => {
        const obj: S3Object = { bucket: 'b', key: 'recordings/clip.mp4', size: 99, lastModified: 'x' };
        expect(fileEntry(undefined, 'recordings/', obj)).toEqual({
            id: 'recordings/clip.mp4', parentId: 'recordings/', name: 'clip.mp4',
            displayPath: 'recordings/clip.mp4', isFolder: false, extension: 'mp4',
            size: 99, lastModified: 'x', permission: undefined,
        });
    });

    it('builds a folder inside a folder', () => {
        expect(folderEntry(undefined, 'recordings/', '2026-05', undefined)).toEqual({
            id: 'recordings/2026-05/', parentId: 'recordings/', name: '2026-05',
            displayPath: 'recordings/2026-05/', isFolder: true, extension: '', permission: undefined,
        });
    });

    it('builds a file at the bucket root', () => {
        const obj: S3Object = { bucket: 'b', key: 'notes.txt', size: 12, lastModified: 'y' };
        expect(fileEntry(undefined, '', obj)).toEqual({
            id: 'notes.txt', parentId: '', name: 'notes.txt', displayPath: 'notes.txt',
            isFolder: false, extension: 'txt', size: 12, lastModified: 'y', permission: undefined,
        });
    });

    // id stays absolute, displayPath goes scope-relative — the two must not be swapped.
    // This is the only case where they differ, so it is the only one that can catch it.
    it('keeps a scoped id absolute and its displayPath relative', () => {
        const obj: S3Object = { bucket: 'b', key: 'team/docs/a.txt', size: 1, lastModified: 'z' };
        expect(fileEntry(SCOPED, 'team/docs/', obj)).toEqual({
            id: 'team/docs/a.txt', parentId: 'team/docs/', name: 'a.txt',
            displayPath: 'docs/a.txt', isFolder: false, extension: 'txt',
            size: 1, lastModified: 'z', permission: undefined,
        });
    });

    it('gives a folder no size or lastModified', () => {
        expect(folderEntry(undefined, '', 'photos', undefined)).toEqual({
            id: 'photos/', parentId: '', name: 'photos', displayPath: 'photos/',
            isFolder: true, extension: '', permission: undefined,
        });
    });

    describe('permission carry', () => {
        it('copies the stamped permission onto a file row', () => {
            const obj = { bucket: 'b', key: 'recordings/a.mp4', size: 1, lastModified: 'x',
                permission: 'READ' } as any;
            expect(fileEntry(undefined, 'recordings/', obj).permission).toBe('READ');
        });

        it('leaves it absent when the target never stamps one', () => {
            const obj = { bucket: 'b', key: 'recordings/a.mp4', size: 1, lastModified: 'x' } as any;
            expect(fileEntry(undefined, 'recordings/', obj).permission).toBeUndefined();
        });

        it('takes a folder permission as an argument, having no object to read', () => {
            expect(folderEntry(undefined, 'recordings/', '2026-05', 'NONE').permission).toBe('NONE');
            expect(folderEntry(undefined, 'recordings/', '2026-05', undefined).permission).toBeUndefined();
        });
    });
});
