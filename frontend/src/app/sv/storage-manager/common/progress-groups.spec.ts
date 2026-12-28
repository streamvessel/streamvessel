import { UploadingFile } from '../service/dto/uploading-file';
import { UploadProgressData } from '../file-actions/file-upload/file-upload-processor/UploadProgressData';
import { buildUploadError } from '../file-actions/file-upload/upload-error';
import { GroupableFolder, GroupableItem, groupRows } from './progress-groups';

const BATCH = 'batch-1';

function uploadingFile(name: string, relativePath = ''): UploadingFile {
    return {
        batchId: BATCH,
        storageDescriptor: { connectionId: 'c1', rootId: 'b1' } as any,
        key: relativePath || name,
        parentId: '',
        fileHandle: { relativePath, file: new File(['x'], name) },
    } as UploadingFile;
}

describe('groupRows', () => {
    let data: UploadProgressData;

    beforeEach(() => { data = new UploadProgressData(); });

    const groups = () => groupRows(data.filesProgress, data.directoriesProgress);
    const group = (key: string) => groups().find(g => g.key === key);

    it('orders groups failed, in progress, queued, uploaded', () => {
        const failed = uploadingFile('failed.txt');
        const active = uploadingFile('active.txt');
        const queued = uploadingFile('queued.txt');
        const done = uploadingFile('done.txt');
        data.add([failed, active, queued, done]);
        data.processProgressEvent({
            status: 'error', uploadingFile: failed, uploadError: buildUploadError('SERVER', 'HTTP 500'),
        });
        data.processProgressEvent({ status: 'uploading', uploadingFile: active, loaded: 1, total: 2 });
        data.processProgressEvent({ status: 'completed', uploadingFile: done });

        expect(groups().map(g => g.key)).toEqual(['failed', 'inProgress', 'queued', 'uploaded']);
    });

    it('omits empty groups entirely', () => {
        data.add([uploadingFile('queued.txt')]);

        expect(groups().map(g => g.key)).toEqual(['queued']);
    });

    it('places a folder with an unstarted child in queued, and in progress once it starts', () => {
        const child = uploadingFile('a.txt', 'docs/a.txt');
        data.add([child]);
        expect(group('queued').rows.length).toBe(1);

        data.processProgressEvent({ status: 'uploading', uploadingFile: child, loaded: 1, total: 2 });

        expect(group('queued')).toBeUndefined();
        expect(group('inProgress').rows[0].folder.name).toBe('docs');
    });

    it('places a settled folder with any failure in failed, as one row', () => {
        const ok = uploadingFile('a.txt', 'docs/a.txt');
        const bad = uploadingFile('b.txt', 'docs/b.txt');
        data.add([ok, bad]);
        data.processProgressEvent({ status: 'completed', uploadingFile: ok });
        data.processProgressEvent({
            status: 'error', uploadingFile: bad, uploadError: buildUploadError('SERVER', 'HTTP 500'),
        });

        expect(group('failed').rows.length, 'one row, not one per file').toBe(1);
        expect(group('uploaded').rows.length, 'its successful child does not get its own group row').toBe(0);
    });

    it('sorts an expanded folder\'s children failed-first', () => {
        const ok = uploadingFile('a.txt', 'docs/a.txt');
        const bad = uploadingFile('z.txt', 'docs/z.txt');
        data.add([ok, bad]);
        data.processProgressEvent({ status: 'completed', uploadingFile: ok });
        data.processProgressEvent({
            status: 'error', uploadingFile: bad, uploadError: buildUploadError('SERVER', 'HTTP 500'),
        });

        expect(group('failed').rows[0].children.map(child => child.name)).toEqual(['z.txt', 'a.txt']);
    });

    it('counts every file in a folder, while the folder itself stays one row', () => {
        const loose = ['x.txt', 'y.txt'].map(name => uploadingFile(name));
        const children = Array.from({ length: 10 }, (_, i) => uploadingFile(`f${i}.txt`, `docs/f${i}.txt`));
        data.add([...loose, ...children]);
        [...loose, ...children].forEach(uploadingFile => data.processProgressEvent({ status: 'completed', uploadingFile }));

        expect(group('uploaded').count, '12 files: 2 loose + 10 inside the folder').toBe(12);
        expect(group('uploaded').rows.length, '3 rows: 2 loose files + 1 collapsed folder').toBe(3);
    });

    // Regression guard. The dialog header ("Uploaded 99 of 99") and the group
    // headers ("UPLOADED - 87") are the same quantity rendered inches apart, so they must
    // never disagree: every file belongs to exactly one group, counted once.
    it('invariant: group counts sum to the header total across a mixed batch', () => {
        const looseFailed = uploadingFile('bad.txt');
        const looseActive = uploadingFile('active.txt');
        const looseQueued = uploadingFile('queued.txt');
        const looseDone = uploadingFile('done.txt');
        const childFailed = uploadingFile('bad.txt', 'docs/bad.txt');
        const childActive = uploadingFile('active.txt', 'docs/active.txt');
        const childQueued = uploadingFile('queued.txt', 'docs/queued.txt');
        const childDone = uploadingFile('done.txt', 'docs/done.txt');
        data.add([looseFailed, looseActive, looseQueued, looseDone,
            childFailed, childActive, childQueued, childDone]);
        [looseFailed, childFailed].forEach(file => data.processProgressEvent({
            status: 'error', uploadingFile: file, uploadError: buildUploadError('SERVER', 'HTTP 500'),
        }));
        [looseActive, childActive].forEach(file => data.processProgressEvent({
            status: 'uploading', uploadingFile: file, loaded: 1, total: 2,
        }));
        [looseDone, childDone].forEach(uploadingFile => data.processProgressEvent({ status: 'completed', uploadingFile }));

        const total = data.overallProgress().total;
        expect(total, '4 loose files + 4 folder children').toBe(8);
        expect(groups().reduce((sum, g) => sum + g.count, 0), 'sum of every group count must equal the header total').toBe(total);
        expect(groups().map(g => [g.key, g.count])).toEqual([
            ['failed', 2], ['inProgress', 2], ['queued', 2], ['uploaded', 2],
        ]);
    });

    it('counts a partly failed folder\'s successes under uploaded, with no uploaded row', () => {
        const bad = uploadingFile('bad.txt', 'docs/bad.txt');
        const good = ['a.txt', 'b.txt', 'c.txt'].map(name => uploadingFile(name, `docs/${name}`));
        data.add([bad, ...good]);
        good.forEach(uploadingFile => data.processProgressEvent({ status: 'completed', uploadingFile }));
        data.processProgressEvent({
            status: 'error', uploadingFile: bad, uploadError: buildUploadError('SERVER', 'HTTP 500'),
        });

        expect(group('failed').count, 'one file failed, not the whole folder').toBe(1);
        expect(group('failed').rows.length, 'the folder, once').toBe(1);
        // The three successes are only reachable through the folder row, which sits in
        // Failed -- so Uploaded is a count-only tally. It still has to be returned, or the
        // counts stop adding up to the header total.
        expect(group('uploaded').count).toBe(3);
        expect(group('uploaded').rows.length).toBe(0);
        expect(groups().reduce((sum, g) => sum + g.count, 0))
            .toBe(data.overallProgress().total);
    });

    it('gives loose files and folder rows distinct ids so trackBy cannot confuse them', () => {
        data.add([uploadingFile('docs'), uploadingFile('a.txt', 'docs/a.txt')]);

        const ids = groups().flatMap(g => g.rows.map(row => row.id));
        expect(new Set(ids).size, 'a file named "docs" and a folder "docs"').toBe(2);
    });

    // Uploads merge same-named folders per batch and never hit this; transfers will not.
    it('gives two same-named folders in one batch distinct row ids', () => {
        const folders: GroupableFolder<GroupableItem>[] = [
            { batchId: 'b', children: [], pending: false, hasFailures: false, identity: 'a/x/' },
            { batchId: 'b', children: [], pending: false, hasFailures: false, identity: 'b/x/' },
        ];
        const rows = groupRows<GroupableItem, GroupableFolder<GroupableItem>>([], folders);

        const ids = rows.flatMap(group => group.rows.map(row => row.id));
        expect(new Set(ids).size).toBe(2);
    });
});
