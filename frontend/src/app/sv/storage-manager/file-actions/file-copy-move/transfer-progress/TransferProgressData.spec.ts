import { HttpErrorResponse } from '@angular/common/http';
import { PartialDeleteError } from '../../../service/dto/partial-delete-error';
import { DeleteStoppedError } from '../../../service/dto/delete-summary';
import { TestBed } from '@angular/core/testing';
import { TransferProgressData } from './TransferProgressData';
import { S3Object } from '../../../service/dto/s3-object';

describe('TransferProgressData', () => {
    let data: TransferProgressData;

    const descriptor = (key: string, isFolder: boolean): any => ({
        batchId: 'b1',
        sourceStorageDescriptor: { connectionId: 'c1', bucket: 'src' },
        destinationStorageDescriptor: { connectionId: 'c1', bucket: 'dst' },
        destinationPrefix: 'target/',
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: key, name: key.replace(/\/$/, '').split('/').pop(), isFolder, size: 10 },
        },
    });
    const object = (key: string): S3Object => ({ key, bucket: 'src', size: 10, lastModified: '' });
    beforeEach(() => { data = new TransferProgressData(); });

    // A consumer combining both streams sees nothing until each has emitted, so a
    // batch of only files would otherwise leave a panel blank for ever.
    it('primes both row streams so either alone is enough to render', () => {
        const seen: string[] = [];
        data.fileProgressChange.subscribe(() => seen.push('files'));
        data.folderProgressChange.subscribe(() => seen.push('folders'));

        expect(seen).toEqual(['files', 'folders']);
    });

    it('creates one row per clipboard item', () => {
        data.addItem(descriptor('a/x.txt', false));
        data.addItem(descriptor('a/f/', true));

        expect(data.filesProgress.length).toBe(1);
        expect(data.foldersProgress.length).toBe(1);
    });

    // The upload derivation (children.some(pending)) reports false for a folder with
    // no children yet, which would file an untouched folder under Done.
    it('keeps a folder pending before its listing has produced anything', () => {
        data.addItem(descriptor('a/f/', true));

        expect(data.foldersProgress[0].pending).toBe(true);
    });

    it('settles a folder only once its listing is done and every child has', () => {
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.objectListed(d, 'a/f/1.txt');
        data.objectCompleted(d, 'a/f/1.txt');
        expect(data.foldersProgress[0].pending).toBe(true);

        data.listingDone('b1', 'a/f/');

        expect(data.foldersProgress[0].pending).toBe(false);
    });

    it('fails a folder whose listing failed, once its in-flight objects settle', () => {
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.objectListed(d, 'a/f/1.txt');
        data.listingFailed('b1', 'a/f/', new Error('nope'));
        expect(data.foldersProgress[0].pending).toBe(true);

        data.objectCompleted(d, 'a/f/1.txt');

        expect(data.foldersProgress[0].pending).toBe(false);
        expect(data.foldersProgress[0].hasFailures).toBe(true);
    });

    it('marks a row started only when told, not when listed', () => {
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.objectListed(d, 'a/f/1.txt');
        expect(data.foldersProgress[0].children[0].started).toBe(false);

        data.objectStarted(d, 'a/f/1.txt', object('a/f/1.txt'));

        expect(data.foldersProgress[0].children[0].started).toBe(true);
    });

    it('records the reason on a failed object', () => {
        const d = descriptor('a/x.txt', false);
        data.addItem(d);
        data.objectFailed(d, 'a/x.txt', { message: 'Access Denied' });

        expect(data.filesProgress[0].failed).toBe(true);
        expect(data.filesProgress[0].errorMessage).toContain('Access Denied');
    });

    // A late event for a row reset() already dropped must not throw: in the upload
    // model a throw here killed the whole queue subscription.
    it('ignores an event for a row it no longer holds', () => {
        const d = descriptor('a/x.txt', false);
        data.addItem(d);
        data.reset();

        expect(() => data.objectCompleted(d, 'a/x.txt')).not.toThrow();
    });


    // A folder's own marker slices to '' and falls back to the folder name; a nested
    // subfolder marker of the same name slices to the same string. Only the key separates them.
    it('gives a folder marker and a same-named nested marker distinct identities', () => {
        const d = descriptor('a/f/', true);
        data.addItem(d);

        data.objectListed(d, 'a/f/');
        data.objectListed(d, 'a/f/f/');

        const children = data.foldersProgress[0].children;
        expect(children.map(child => child.name)).toEqual(['f/', 'f/']);
        expect(new Set(children.map(child => child.identity)).size).toBe(2);
    });

    // An app-created folder is a zero-byte marker object at the prefix itself, and the
    // listing returns it, so the folder's own key arrives as one of its children.
    it('names the folder marker rather than rendering a blank row', () => {
        const d = descriptor('a/f/', true);
        data.addItem(d);

        data.objectListed(d, 'a/f/');

        expect(data.foldersProgress[0].children[0].name).toBeTruthy();
    });

    it('reports a folder child count that climbs as objects are listed', () => {
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.objectListed(d, 'a/f/1.txt');
        data.objectListed(d, 'a/f/2.txt');
        data.objectCompleted(d, 'a/f/1.txt');

        expect(data.foldersProgress[0].children.length).toBe(2);
        expect(data.foldersProgress[0].completedChildren).toBe(1);
    });

    it('captures the object a row started with', () => {
        const d = descriptor('a/x.txt', false);
        data.addItem(d);
        data.objectStarted(d, 'a/x.txt', object('a/x.txt'));

        expect(data.filesProgress[0].s3Object.key).toBe('a/x.txt');
    });

    it('reports a file item that completed', () => {
        const seen: any[] = [];
        data.itemSucceeded$.subscribe(d => seen.push(d));
        const d = descriptor('a/x.txt', false);
        data.addItem(d);
        data.objectStarted(d, 'a/x.txt', object('a/x.txt'));
        data.objectCompleted(d, 'a/x.txt');

        expect(seen).toEqual([d]);
    });

    it('reports a folder whose last child completes after its listing', () => {
        const seen: any[] = [];
        data.itemSucceeded$.subscribe(d => seen.push(d));
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.objectListed(d, 'a/f/1.txt');
        data.listingDone('b1', 'a/f/');
        expect(seen).toEqual([]);

        data.objectCompleted(d, 'a/f/1.txt');

        expect(seen).toEqual([d]);
    });

    // Pages drain while jobs run, so the children can all finish first. An implementation
    // that only checks the predicate on object events never fires for this ordering.
    it('reports a folder whose children all complete before its listing does', () => {
        const seen: any[] = [];
        data.itemSucceeded$.subscribe(d => seen.push(d));
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.objectListed(d, 'a/f/1.txt');
        data.objectCompleted(d, 'a/f/1.txt');
        expect(seen).toEqual([]);

        data.listingDone('b1', 'a/f/');

        expect(seen).toEqual([d]);
    });

    it('does not report a folder whose listing failed', () => {
        const seen: any[] = [];
        data.itemSucceeded$.subscribe(d => seen.push(d));
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.objectListed(d, 'a/f/1.txt');
        data.objectCompleted(d, 'a/f/1.txt');
        data.listingFailed('b1', 'a/f/', new Error('nope'));

        expect(seen).toEqual([]);
    });

    it('reports an item once, not on every later event', () => {
        const seen: any[] = [];
        data.itemSucceeded$.subscribe(d => seen.push(d));
        const d = descriptor('a/x.txt', false);
        data.addItem(d);
        data.objectStarted(d, 'a/x.txt', object('a/x.txt'));
        data.objectCompleted(d, 'a/x.txt');
        data.objectCompleted(d, 'a/x.txt');

        expect(seen.length).toBe(1);
    });

    it('records the reason a listing failed', () => {
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.listingFailed('b1', 'a/f/', { message: 'Access Denied' });

        expect(data.foldersProgress[0].errorMessage).toContain('Access Denied');
    });

    it('counts settled failures', () => {
        const d = descriptor('a/x.txt', false);
        data.addItem(d);
        data.objectStarted(d, 'a/x.txt', object('a/x.txt'));
        data.objectFailed(d, 'a/x.txt', { message: 'nope' });

        expect(data.retryableCount()).toBe(1);
    });

    // A single-row version of this passes without any gate: an unsettled row is not
    // failed, so a bare failed-count returns 0 either way. This one needs the gate.
    it('offers no retry while any row is still pending, even with a settled failure', () => {
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.objectListed(d, 'a/f/1.txt');
        data.objectListed(d, 'a/f/2.txt');
        data.objectStarted(d, 'a/f/1.txt', object('a/f/1.txt'));
        data.objectFailed(d, 'a/f/1.txt', { message: 'nope' });
        data.objectStarted(d, 'a/f/2.txt', object('a/f/2.txt'));
        expect(data.retryableCount()).toBe(0);

        data.objectCompleted(d, 'a/f/2.txt');
        data.listingDone('b1', 'a/f/');

        expect(data.retryableCount()).toBe(1);
    });

    it('clears the failure and pushes the rows on retry', () => {
        const asked: any[] = [];
        data.retryRequests$.subscribe(rows => asked.push(rows));
        const d = descriptor('a/x.txt', false);
        data.addItem(d);
        data.objectStarted(d, 'a/x.txt', object('a/x.txt'));
        data.objectFailed(d, 'a/x.txt', { message: 'nope' });

        data.retryAllFailed();

        const row = data.filesProgress[0];
        expect([row.failed, row.started, row.errorMessage]).toEqual([false, false, '']);
        expect(asked[0]).toEqual([row]);
    });

    it('does not retry a row that already completed', () => {
        const d = descriptor('a/x.txt', false);
        data.addItem(d);
        data.objectStarted(d, 'a/x.txt', object('a/x.txt'));
        data.objectCompleted(d, 'a/x.txt');
        data.objectFailed(d, 'a/x.txt', { message: 'late' });

        expect(data.retryableCount()).toBe(0);
    });

    it('pushes nothing when there is nothing to retry', () => {
        const asked: any[] = [];
        data.retryRequests$.subscribe(rows => asked.push(rows));

        data.retryAllFailed();

        expect(asked).toEqual([]);
    });

    it('lifts a folder out of Failed when its last failed child resets', () => {
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.objectListed(d, 'a/f/1.txt');
        data.objectStarted(d, 'a/f/1.txt', object('a/f/1.txt'));
        data.objectFailed(d, 'a/f/1.txt', { message: 'nope' });
        data.listingDone('b1', 'a/f/');
        expect(data.foldersProgress[0].hasFailures).toBe(true);

        data.retryAllFailed();

        expect(data.foldersProgress[0].hasFailures).toBe(false);
    });

    // Both kinds of failure on one folder. Correct, not a bug: the folder genuinely did
    // not transfer completely, so it returns to Failed on the listing alone.
    it('keeps a listing-failed folder in Failed after its children retry successfully', () => {
        const d = descriptor('a/f/', true);
        data.addItem(d);
        data.objectListed(d, 'a/f/1.txt');
        data.objectStarted(d, 'a/f/1.txt', object('a/f/1.txt'));
        data.objectFailed(d, 'a/f/1.txt', { message: 'nope' });
        data.listingFailed('b1', 'a/f/', { message: 'listing died' });

        data.retryAllFailed();
        data.objectStarted(d, 'a/f/1.txt', object('a/f/1.txt'));
        data.objectCompleted(d, 'a/f/1.txt');

        expect(data.foldersProgress[0].hasFailures).toBe(true);
        expect(data.foldersProgress[0].errorMessage).toContain('listing died');
    });

    describe('overallProgress', () => {
        it('fills the bar once every object has settled, however it settled', () => {
            const a = descriptor('a.txt', false);
            const b = descriptor('b.txt', false);
            data.addItem(a);
            data.addItem(b);
            data.objectCompleted(a, 'a.txt');
            data.objectFailed(b, 'b.txt', { message: 'nope' });

            const progress = data.overallProgress();
            expect(progress.percentage).toBe(100);
            expect(progress.completed).toBe(1);
            expect(progress.failed).toBe(1);
        });

        it('treats a failed object as decided while another is still running', () => {
            const a = descriptor('a.txt', false);
            const b = descriptor('b.txt', false);
            data.addItem(a);
            data.addItem(b);
            data.objectFailed(a, 'a.txt', { message: 'nope' });
            data.objectStarted(b, 'b.txt', object('b.txt'));

            expect(data.overallProgress().percentage).toBe(50);
        });

        it('fills the bar for a batch with nothing in it, but only once it has listed', () => {
            data.addItem(descriptor('a/f/', true));

            expect(data.overallProgress().percentage).toBe(0);

            data.listingDone('b1', 'a/f/');

            const progress = data.overallProgress();
            expect(progress.total).toBe(0);
            expect(progress.percentage).toBe(100);
        });

        it('keeps the bar below full when a listing failed, and marks the batch failed', () => {
            const d = descriptor('a/f/', true);
            data.addItem(d);
            data.objectListed(d, 'a/f/1.txt');
            data.objectCompleted(d, 'a/f/1.txt');
            data.listingFailed('b1', 'a/f/', { message: 'listing died' });

            const progress = data.overallProgress();
            expect(progress.percentage).toBe(99);
            expect(progress.anyFailure).toBe(true);
            // The folder is not an object, so it is not in a count the panel reads as one.
            expect(progress.failed).toBe(0);
        });

        // The total counts what the listing has found so far, so a batch whose objects
        // have all settled is not finished while more of them may still arrive.
        it('keeps the bar below full while a folder is still listing', () => {
            const d = descriptor('a/f/', true);
            data.addItem(d);
            data.objectListed(d, 'a/f/1.txt');
            data.objectFailed(d, 'a/f/1.txt', { message: 'nope' });

            expect(data.overallProgress().percentage).toBe(99);
        });

        it('counts only objects in the tally, so it cannot run past the total', () => {
            const d = descriptor('a/f/', true);
            data.addItem(d);
            data.objectListed(d, 'a/f/1.txt');
            data.objectListed(d, 'a/f/2.txt');
            data.objectCompleted(d, 'a/f/1.txt');
            data.objectFailed(d, 'a/f/2.txt', { message: 'nope' });
            data.listingFailed('b1', 'a/f/', { message: 'listing died' });

            const progress = data.overallProgress();
            expect(progress.failed).toBe(1);
            expect(progress.completed + progress.failed).toBeLessThanOrEqual(progress.total);
        });

        it('walks the bar back and clears the tally when a failure is retried', () => {
            const a = descriptor('a.txt', false);
            const b = descriptor('b.txt', false);
            data.addItem(a);
            data.addItem(b);
            data.objectCompleted(a, 'a.txt');
            data.objectFailed(b, 'b.txt', { message: 'nope' });

            data.retryAllFailed();

            const progress = data.overallProgress();
            expect(progress.percentage).toBe(50);
            expect(progress.failed).toBe(0);
        });
    });

    describe('clearAll and hasPendingTransfers', () => {
        it('reports pending while a row is unsettled and stops after clearAll', () => {
            data.addItem(descriptor('f.txt', false));

            expect(data.hasPendingTransfers()).toBe(true);

            data.clearAll();

            expect(data.filesProgress.length).toBe(0);
            expect(data.hasPendingTransfers()).toBe(false);
        });

        it('reports nothing pending once every row has settled', () => {
            const d = descriptor('f.txt', false);
            data.addItem(d);
            data.objectCompleted(d, 'f.txt');

            expect(data.hasPendingTransfers()).toBe(false);
        });
    });

    describe('a rename', () => {
        const renameOf = (key: string, isFolder: boolean, targetName: string): any => ({ ...descriptor(key, isFolder), targetName, rename: true });

        it('names the row after the new name', () => {
            data.addItem(renameOf('a/old/', true, 'new'));
            expect(data.foldersProgress[0].name).toBe('new');
        });

        it('reads as renamed only while every row is a rename', () => {
            data.addItem(renameOf('a/old.txt', false, 'new.txt'));
            expect(data.onlyRenames()).toBe(true);
            expect(data.words().did).toBe('Renamed');

            data.addItem(descriptor('b.txt', false));
            expect(data.onlyRenames()).toBe(false);
        });

        it('reads as nothing in particular when the panel is empty', () => {
            expect(data.onlyRenames()).toBe(false);
        });
    });
});

describe('TransferProgressData, bytes', () => {
    let data: TransferProgressData;

    const descriptor = (key: string): any => ({
        batchId: 'b1',
        sourceStorageDescriptor: { connectionId: 'c1', bucket: 'src' },
        destinationStorageDescriptor: { connectionId: 'c2', bucket: 'dst' },
        destinationPrefix: 'target/',
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: key, name: key.split('/').pop(), isFolder: false, size: 2000 },
        },
    });
    const object = (key: string, size: number): S3Object => ({ key, bucket: 'src', size, lastModified: '' });
    const row = () => data.filesProgress[0];

    beforeEach(() => { data = new TransferProgressData(); });

    // A multi-gigabyte object is one row that finishes in one step, so counting objects
    // leaves the panel at nothing for the whole transfer.
    it('reports how far through an object it is', () => {
        const d = descriptor('a/big.bin');
        data.addItem(d);
        data.objectStarted(d, 'a/big.bin', object('a/big.bin', 2000));

        data.objectProgress(d, 'a/big.bin', 500);

        expect(row().loaded).toBe(500);
        expect(row().total).toBe(2000);
        expect(row().percentage).toBe(25);
    });

    it('says nothing about progress for a transfer that cannot report it', () => {
        const d = descriptor('a/x.txt');
        data.addItem(d);
        data.objectStarted(d, 'a/x.txt', object('a/x.txt', 0));

        expect(row().percentage).toBeNull();
    });

    // The upload panel's bar follows bytes, so one large file fills it as it goes; counting
    // objects left a single relayed recording at nothing until it landed.
    it('fills the overall bar by bytes once objects report them', () => {
        const a = descriptor('a/one.bin');
        const b = descriptor('a/two.bin');
        data.addItem(a);
        data.addItem(b);
        data.objectStarted(a, 'a/one.bin', object('a/one.bin', 3000));
        data.objectStarted(b, 'a/two.bin', object('a/two.bin', 1000));

        data.objectProgress(a, 'a/one.bin', 1500);
        data.objectProgress(b, 'a/two.bin', 500);

        const overall = data.overallProgress();
        expect(overall.percentage).toBe(50);
        expect(overall.loadedBytes).toBe(2000);
        expect(overall.totalBytes).toBe(4000);
    });

    // Sizes come from the listing, so a file not yet started still counts: the bar must not
    // read by count while files queue and switch to bytes, lower, once the last one starts.
    it('counts bytes while some objects are still queued', () => {
        const a = descriptor('a/one.bin');
        const b = descriptor('a/two.bin');
        data.addItem(a);
        data.addItem(b);
        data.objectStarted(a, 'a/one.bin', object('a/one.bin', 2000));
        data.objectProgress(a, 'a/one.bin', 1000);

        // Both rows are 2000 bytes (the item's size), and one is half done.
        expect(data.overallProgress().totalBytes).toBe(4000);
        expect(data.overallProgress().percentage).toBe(25);
    });

    it('counts a settled object whole', () => {
        const a = descriptor('a/one.bin');
        const b = descriptor('a/two.bin');
        data.addItem(a);
        data.addItem(b);
        data.objectStarted(a, 'a/one.bin', object('a/one.bin', 1000));
        data.objectStarted(b, 'a/two.bin', object('a/two.bin', 1000));
        data.objectProgress(a, 'a/one.bin', 200);
        data.objectCompleted(a, 'a/one.bin');

        expect(data.overallProgress().loadedBytes).toBe(1000);
        expect(data.overallProgress().percentage).toBe(50);
    });

    it('counts objects where none reports its bytes', () => {
        const a = descriptor('a/one.bin');
        data.addItem(a);
        data.objectStarted(a, 'a/one.bin', object('a/one.bin', 1000));

        expect(data.overallProgress().totalBytes).toBeNull();
        expect(data.overallProgress().percentage).toBe(0);
    });

    // A Webex audio file lists with no size: there is nothing to count its bytes against.
    it('counts objects where one has no known size', () => {
        const a = descriptor('a/one.bin');
        const b = descriptor('a/audio.m4a');
        data.addItem(a);
        data.addItem(b);
        data.objectStarted(a, 'a/one.bin', object('a/one.bin', 1000));
        data.objectStarted(b, 'a/audio.m4a', object('a/audio.m4a', 0));
        data.objectProgress(a, 'a/one.bin', 500);

        expect(data.overallProgress().totalBytes).toBeNull();
    });

    it('never overruns the bar when the object grew after it was listed', () => {
        const d = descriptor('a/big.bin');
        data.addItem(d);
        data.objectStarted(d, 'a/big.bin', object('a/big.bin', 2000));

        data.objectProgress(d, 'a/big.bin', 2600);

        expect(row().percentage).toBe(100);
    });

    it('never goes backwards when a part is retried', () => {
        const d = descriptor('a/big.bin');
        data.addItem(d);
        data.objectStarted(d, 'a/big.bin', object('a/big.bin', 2000));
        data.objectProgress(d, 'a/big.bin', 1200);

        data.objectProgress(d, 'a/big.bin', 400);

        expect(row().loaded).toBe(1200);
    });
});

describe('TransferProgressData, rate', () => {
    let data: TransferProgressData;
    let clock: number;

    const descriptor = (key: string): any => ({
        batchId: 'b1',
        sourceStorageDescriptor: { connectionId: 'c1', bucket: 'src' },
        destinationStorageDescriptor: { connectionId: 'c2', bucket: 'dst' },
        destinationPrefix: 'target/',
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: key, name: 'big.bin', isFolder: false, size: 10_000_000 },
        },
    });
    const object = (key: string, size: number): S3Object => ({ key, bucket: 'src', size, lastModified: '' });
    const row = () => data.filesProgress[0];

    beforeEach(() => {
        clock = 1000;
        data = new TransferProgressData();
        data.now = () => clock;
    });

    // A device upload reports only as each part completes, and with two parts in flight the
    // second lands milliseconds after the first. Divided by that gap it reads as a link
    // hundreds of times faster than the real one.
    it('ignores a second reading that lands milliseconds after the first', () => {
        const d = descriptor('a/big.bin');
        data.addItem(d);
        data.objectStarted(d, 'a/big.bin', object('a/big.bin', 100_000_000));
        clock = 3000;
        data.objectProgress(d, 'a/big.bin', 5_000_000);
        const settled = row().bytesPerSecond;

        clock = 3_010;
        data.objectProgress(d, 'a/big.bin', 10_000_000);

        expect(row().bytesPerSecond).toBe(settled);
        expect(row().loaded).toBe(10_000_000);
    });

    it('starts the bytes again for a retried object', () => {
        const d = descriptor('a/big.bin');
        data.addItem(d);
        data.objectStarted(d, 'a/big.bin', object('a/big.bin', 2_000_000_000));
        clock = 2000;
        data.objectProgress(d, 'a/big.bin', 1_500_000_000);
        data.objectFailed(d, 'a/big.bin', { message: 'boom' });

        clock = 60_000;
        data.retryAllFailed();

        expect(row().loaded).toBe(0);
        expect(row().bytesPerSecond).toBeNull();

        // Without the reset this first reading is 1.5 GB over half a second.
        clock = 60_500;
        data.objectProgress(d, 'a/big.bin', 5_000_000);
        expect(row().bytesPerSecond).toBe(10_000_000);
    });

    it('reports how fast the bytes are moving', () => {
        const d = descriptor('a/big.bin');
        data.addItem(d);
        data.objectStarted(d, 'a/big.bin', object('a/big.bin', 10_000_000));

        clock = 2000;
        data.objectProgress(d, 'a/big.bin', 1_200_000);

        expect(row().bytesPerSecond).toBe(1_200_000);
    });

    // Parts land in bursts, so the reading from any single one is meaningless on its own.
    it('smooths the reading rather than following each part', () => {
        const d = descriptor('a/big.bin');
        data.addItem(d);
        data.objectStarted(d, 'a/big.bin', object('a/big.bin', 10_000_000));
        clock = 2000;
        data.objectProgress(d, 'a/big.bin', 1_000_000);

        clock = 3000;
        data.objectProgress(d, 'a/big.bin', 5_000_000);

        expect(row().bytesPerSecond).toBeGreaterThan(1_000_000);
        expect(row().bytesPerSecond).toBeLessThan(4_000_000);
    });

    it('says nothing until it has two readings to compare', () => {
        const d = descriptor('a/big.bin');
        data.addItem(d);
        data.objectStarted(d, 'a/big.bin', object('a/big.bin', 10_000_000));

        expect(row().bytesPerSecond).toBeNull();
    });

    it('stops reporting a rate once the object is done', () => {
        const d = descriptor('a/big.bin');
        data.addItem(d);
        data.objectStarted(d, 'a/big.bin', object('a/big.bin', 10_000_000));
        clock = 2000;
        data.objectProgress(d, 'a/big.bin', 1_000_000);

        data.objectCompleted(d, 'a/big.bin');

        expect(row().bytesPerSecond).toBeNull();
    });
});

describe('TransferProgressData — injectability', () => {

    // SvModule provides this class, so a constructor argument Angular cannot supply
    // breaks every screen that reaches the file-action layer, with the unit suite
    // green: the specs above all construct it by hand.
    it('is constructed by Angular', () => {
        TestBed.configureTestingModule({ providers: [TransferProgressData] });

        expect(TestBed.inject(TransferProgressData)).toBeTruthy();
    });

    describe('title', () => {
        const scope = { connectionId: 'c', rootId: 'bucket' };
        const item = (name: string, isFolder = false) => ({ id: `from/${name}${isFolder ? '/' : ''}`, parentId: 'from/', displayPath: name, name, isFolder, extension: '' });
        const descriptor = (name: string, action: 'copy' | 'move', prefix = 'photos/', extra = {}): any => ({
            sourceStorageDescriptor: scope, destinationStorageDescriptor: scope, destinationPrefix: prefix,
            batchId: 'b', copyMoveItemsHandle: { action, sourceItem: item(name) }, ...extra,
        });

        it('says what is moving and where to, then that it moved', () => {
            const data = new TransferProgressData();
            const d = descriptor('a.txt', 'move');
            data.addItem(d);
            expect(data.title()).toBe('Moving a.txt to photos/');
            data.objectCompleted(d, 'from/a.txt');
            expect(data.title()).toBe('Moved a.txt to photos/');
        });

        it('counts several items going to one place', () => {
            const data = new TransferProgressData();
            data.addItem(descriptor('a.txt', 'copy'));
            data.addItem(descriptor('b.txt', 'copy'));
            expect(data.title()).toBe('Copying 2 items to photos/');
        });

        // A Drive folder's id is no name; the scope carries the one the picker gave.
        it('names a root by its name where its id is an opaque token', () => {
            const data = new TransferProgressData();
            const drive = { connectionId: 'drive:1oYj', connector: 'drive', rootId: '1oYjDQGYb4Y65', rootName: 'Recordings' };
            data.addItem(descriptor('a.txt', 'copy', '', { destinationStorageDescriptor: drive }));
            expect(data.title()).toBe('Copying a.txt to Recordings/');
        });

        it('says transferring when the items do different things', () => {
            const data = new TransferProgressData();
            data.addItem(descriptor('a.txt', 'copy'));
            data.addItem(descriptor('b.txt', 'move'));
            expect(data.title()).toBe('Transferring 2 items to photos/');
            expect(data.words().stop).toBe('Stop transferring');
        });

        // "Could not copy 3 items" reads as though nothing was copied.
        it('says what was done when only some items failed', () => {
            const data = new TransferProgressData();
            const a = descriptor('a.txt', 'copy');
            const b = descriptor('b.txt', 'copy');
            const c = descriptor('c.txt', 'copy');
            [a, b, c].forEach(d => data.addItem(d));
            data.objectCompleted(a, 'from/a.txt');
            data.objectCompleted(b, 'from/b.txt');
            data.objectFailed(c, 'from/c.txt', { message: 'boom' });
            expect(data.title()).toBe('Copied 2 of 3 items to photos/');
        });

        it('counts the places when the items go to different ones', () => {
            const data = new TransferProgressData();
            data.addItem(descriptor('a.txt', 'copy'));
            data.addItem(descriptor('b.txt', 'copy', 'docs/'));
            expect(data.title()).toBe('Copying 2 items to 2 places');
        });

        it('names a rename by both names', () => {
            const data = new TransferProgressData();
            data.addItem(descriptor('a.txt', 'move', 'from/', { rename: true, targetName: 'b.txt' }));
            expect(data.title()).toBe('Renaming a.txt to b.txt');
        });

        it('names a folder being deleted, and says when it is gone', () => {
            const data = new TransferProgressData();
            const row = data.deletionStarted('old');
            expect(data.title()).toBe('Deleting old/');
            data.deletionSettled(row, { deleted: 12 });
            expect(data.title()).toBe('Deleted old/');
            expect(row.doneLabel).toBe('12 objects deleted');
        });

        it('says a folder delete stopped on request, with how far it got', () => {
            const data = new TransferProgressData();
            const row = data.deletionStarted('old');
            const stop = vi.fn();
            row.stop = stop;
            expect(data.hasStoppableDeletions()).toBe(true);

            data.stopDeletions();
            expect(stop).toHaveBeenCalledTimes(1);
            data.deletionProgressed(row, 1000);
            data.deletionSettled(row, { error: new DeleteStoppedError() });

            expect(row.status).toBe('stopped');
            expect(row.doneLabel).toBe('Stopped · 1000 objects deleted');
            expect(data.title()).toBe('Stopped deleting old/');
            expect(data.hasStoppableDeletions()).toBe(false);
        });

        it('forgets the rows a dialog showed to the end, and only those', () => {
            const data = new TransferProgressData();
            const shown = data.deletionStarted('old');
            const other = data.deletionStarted('new');

            data.deletionsForgotten([shown]);

            expect(data.deletions).toEqual([other]);
        });

        it('keeps a folder delete still running when the transfers are cleared', () => {
            const data = new TransferProgressData();
            const done = data.deletionStarted('old');
            data.deletionSettled(done, { deleted: 2 });
            const running = data.deletionStarted('new');

            data.clearTransfers();

            expect(data.deletions).toEqual([running]);
        });

        it('offers no second stop once one was asked for', () => {
            const data = new TransferProgressData();
            const row = data.deletionStarted('old');
            row.stop = () => undefined;

            data.deletionsStopping([row]);

            expect(data.hasStoppableDeletions()).toBe(false);
        });

        it('offers no stop for a folder delete that cannot stop', () => {
            const data = new TransferProgressData();
            data.deletionStarted('old');

            expect(data.hasStoppableDeletions()).toBe(false);
        });

        it('counts a folder delete page by page while it runs, and stops counting once settled', () => {
            const data = new TransferProgressData();
            const row = data.deletionStarted('old');
            expect(row.pendingLabel).toBe('Deleting…');
            data.deletionProgressed(row, 1000);
            data.deletionProgressed(row, 204);
            expect(row.pendingLabel).toBe('Deleting… 1204 objects deleted');
            data.deletionSettled(row, { deleted: 1204 });
            data.deletionProgressed(row, 1);
            expect(row.doneLabel).toBe('1204 objects deleted');
        });

        it('keeps the running count when a folder delete fails or settles without one', () => {
            const data = new TransferProgressData();
            const failed = data.deletionStarted('old');
            data.deletionProgressed(failed, 3000);
            data.deletionSettled(failed, { error: new HttpErrorResponse({ status: 502, statusText: 'OK', url: 'http://x/be/api/s3/object/folder/page?connectionId=c' }) });
            expect(failed.errorMessage).toBe('The server answered 502. 3000 objects were deleted before it stopped.');

            const silent = data.deletionStarted('new');
            data.deletionProgressed(silent, 5);
            data.deletionSettled(silent, { deleted: null });
            expect(silent.doneLabel).toBe('5 objects deleted');
        });

        it('says the server was not reached, and minds the grammar of one object', () => {
            const data = new TransferProgressData();
            const row = data.deletionStarted('old');
            data.deletionProgressed(row, 1);
            data.deletionSettled(row, { error: new HttpErrorResponse({ status: 0, statusText: 'Unknown Error' }) });
            expect(row.errorMessage).toBe('The server could not be reached. 1 object was deleted before it stopped.');
        });

        it('says what was refused without claiming the delete stopped', () => {
            const data = new TransferProgressData();
            const row = data.deletionStarted('old');
            data.deletionProgressed(row, 1310);
            const refused = new PartialDeleteError(1310, [{ key: 'old/a.pdf', code: 'AccessDenied' }]);
            data.deletionSettled(row, { error: refused });
            expect(row.errorMessage).toBe(refused.message);
        });

        it("relays the backend's own reason for a failed page", () => {
            const data = new TransferProgressData();
            const row = data.deletionStarted('old');
            data.deletionSettled(row, { error: new HttpErrorResponse({ status: 400, error: { message: "keyPrefix must name a folder and end in '/'" } }) });
            expect(row.errorMessage).toBe("keyPrefix must name a folder and end in '/'.");
        });

        // A falsy error is still an error.
        it('says a folder delete failed, whatever it failed with', () => {
            const data = new TransferProgressData();
            const row = data.deletionStarted('old');
            data.deletionSettled(row, { error: undefined });
            expect(row.status).toBe('failed');
            expect(data.title()).toBe('Could not delete old/');
        });

        it('does not say a move happened when it failed', () => {
            const data = new TransferProgressData();
            const d = descriptor('a.txt', 'move');
            data.addItem(d);
            data.objectFailed(d, 'from/a.txt', new Error('denied'));
            expect(data.title()).toBe('Could not move a.txt to photos/');
        });

        it('keeps a settled folder delete in the title over an earlier transfer', () => {
            const data = new TransferProgressData();
            const d = descriptor('a.txt', 'copy');
            data.addItem(d);
            data.objectCompleted(d, 'from/a.txt');
            const row = data.deletionStarted('old');
            data.deletionSettled(row, { error: new Error('denied') });
            expect(data.title()).toBe('Could not delete old/');
        });

        it('names a folder delete still running over a transfer that finished', () => {
            const data = new TransferProgressData();
            const d = descriptor('a.txt', 'copy');
            data.addItem(d);
            data.objectCompleted(d, 'from/a.txt');
            data.deletionStarted('old');
            expect(data.title()).toBe('Deleting old/');
        });
    });
});

describe('TransferProgressData panel speed', () => {
    let data: TransferProgressData;
    let clock: number;

    const descriptor = (key: string, isFolder = false): any => ({
        batchId: 'b1',
        sourceStorageDescriptor: { connectionId: 'c1', bucket: 'src' },
        destinationStorageDescriptor: { connectionId: 'c2', bucket: 'dst' },
        destinationPrefix: 'target/',
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: key, name: key.replace(/\/$/, '').split('/').pop(), isFolder, size: 0 },
        },
    });
    const object = (key: string, size: number): S3Object => ({ key, bucket: 'src', size, lastModified: '' });

    beforeEach(() => {
        clock = 1000;
        data = new TransferProgressData();
        data.now = () => clock;
    });

    it('adds up the bytes of every object in flight', () => {
        const a = descriptor('a.bin');
        const b = descriptor('b.bin');
        data.addItem(a);
        data.addItem(b);
        data.objectStarted(a, 'a.bin', object('a.bin', 10_000_000));
        data.objectStarted(b, 'b.bin', object('b.bin', 10_000_000));

        clock = 2000;
        data.objectProgress(a, 'a.bin', 1_000_000);
        data.objectProgress(b, 'b.bin', 1_000_000);

        // The second reading lands inside the window, so the first measured only a's bytes.
        clock = 3000;
        data.objectProgress(a, 'a.bin', 2_000_000);
        const overall = data.overallProgress();
        expect(overall.bytesPerSecond).toBe(Math.round(1_000_000 * 0.6 + 2_000_000 * 0.4));
        expect(overall.objectsPerSecond).toBeNull();
    });

    it('estimates the time left from the bytes still to move', () => {
        const a = descriptor('a.bin');
        data.addItem(a);
        data.objectStarted(a, 'a.bin', object('a.bin', 10_000_000));
        clock = 2000;
        data.objectProgress(a, 'a.bin', 1_000_000);

        expect(data.overallProgress().secondsLeft).toBe(9);
    });

    it('guesses the size of objects not started yet, and waits for the listing', () => {
        const f = descriptor('f/', true);
        data.addItem(f);
        data.objectListed(f, 'f/1.bin');
        data.objectListed(f, 'f/2.bin');
        data.objectStarted(f, 'f/1.bin', object('f/1.bin', 4_000_000));
        clock = 2000;
        data.objectProgress(f, 'f/1.bin', 2_000_000);

        expect(data.overallProgress().bytesPerSecond).toBe(2_000_000);
        expect(data.overallProgress().secondsLeft).toBeNull();

        data.listingDone('b1', 'f/');
        expect(data.overallProgress().secondsLeft).toBe((2_000_000 + 4_000_000) / 2_000_000);
    });

    // A copy the storage makes itself reports no bytes, but its sizes are known: the pace counts
    // them as each object lands, not only the few bytes some other object reported.
    it('credits a finished object with the bytes no reading counted', () => {
        const big = descriptor('big.bin');
        const small = descriptor('small.bin');
        data.addItem(big);
        data.addItem(small);
        data.objectStarted(small, 'small.bin', object('small.bin', 40_000));
        data.objectStarted(big, 'big.bin', object('big.bin', 10_000_000));
        data.objectProgress(small, 'small.bin', 40_000);

        clock = 2000;
        data.objectCompleted(big, 'big.bin');

        expect(data.overallProgress().bytesPerSecond).toBe(10_040_000);
    });

    // A copy the storage makes itself counts nothing until it lands. Sampled only on a count,
    // the pace kept what it first saw, one small object's bytes, while megabytes landed after.
    it('samples the pace when it is read, not only when something is counted', () => {
        const big = descriptor('big.bin');
        const small = descriptor('small.bin');
        data.addItem(big);
        data.addItem(small);
        data.objectStarted(small, 'small.bin', object('small.bin', 40_000));
        data.objectStarted(big, 'big.bin', object('big.bin', 10_000_000));
        clock = 3000;
        data.objectProgress(small, 'small.bin', 40_000);
        clock = 3_100;
        data.objectCompleted(big, 'big.bin');

        clock = 4000;

        expect(data.overallProgress().bytesPerSecond).toBeGreaterThan(1_000_000);
    });

    // A device upload reports only as each part lands; the redraws between must not read as a stall.
    it('keeps the pace between readings rather than sampling a count that has not moved', () => {
        const a = descriptor('a.bin');
        data.addItem(a);
        data.objectStarted(a, 'a.bin', object('a.bin', 10_000_000));
        clock = 2000;
        data.objectProgress(a, 'a.bin', 1_000_000);
        const before = data.overallProgress().bytesPerSecond;

        clock = 3000;

        expect(data.overallProgress().bytesPerSecond).toBe(before);
    });

    it('credits no bytes to a rename, whose pace is objects', () => {
        const a = { ...descriptor('a.bin'), rename: true, targetName: 'b.bin' };
        data.addItem(a);
        data.objectStarted(a, 'a.bin', object('a.bin', 10_000_000));
        clock = 2000;
        data.objectCompleted(a, 'a.bin');
        data.addItem(descriptor('c.bin'));

        expect(data.overallProgress().bytesPerSecond).toBeNull();
    });

    it('counts objects instead when no size is known', () => {
        const keys = ['1', '2', '3', '4'];
        const f = descriptor('f/', true);
        data.addItem(f);
        keys.forEach(k => data.objectListed(f, 'f/' + k));
        data.listingDone('b1', 'f/');
        keys.forEach(k => data.objectStarted(f, 'f/' + k, object('f/' + k, 0)));

        clock = 2000;
        data.objectCompleted(f, 'f/1');
        expect(data.overallProgress().objectsPerSecond).toBe(1);
        // Lands inside the window: counted, measured with the next one.
        data.objectCompleted(f, 'f/2');
        expect(data.overallProgress().objectsPerSecond).toBe(1);

        clock = 3000;
        data.objectCompleted(f, 'f/3');
        const overall = data.overallProgress();
        expect(overall.bytesPerSecond).toBeNull();
        expect(overall.objectsPerSecond).toBeCloseTo(1 * 0.6 + 2 * 0.4);
        expect(overall.secondsLeft).toBeCloseTo(1 / 1.4);
    });

    it('drops the rate once nothing is running, and measures the next transfer afresh', () => {
        const a = descriptor('a.bin');
        data.addItem(a);
        data.objectStarted(a, 'a.bin', object('a.bin', 10_000_000));
        clock = 2000;
        data.objectProgress(a, 'a.bin', 5_000_000);
        data.objectCompleted(a, 'a.bin');

        expect(data.overallProgress().bytesPerSecond).toBeNull();
        expect(data.overallProgress().secondsLeft).toBeNull();

        // An hour idle must not dilute the next transfer's first reading.
        clock = 3_600_000;
        const b = descriptor('b.bin');
        data.addItem(b);
        data.objectStarted(b, 'b.bin', object('b.bin', 10_000_000));
        clock = 3_601_000;
        data.objectProgress(b, 'b.bin', 3_000_000);
        expect(data.overallProgress().bytesPerSecond).toBe(3_000_000);
    });

    // A closed panel resets its rows while their jobs keep running.
    it('does not start measuring for a job whose row is gone', () => {
        const a = descriptor('a.bin');
        data.addItem(a);
        data.reset();
        data.objectStarted(a, 'a.bin', object('a.bin', 10_000_000));

        clock = 3_600_000;
        const b = descriptor('b.bin');
        data.addItem(b);
        data.objectStarted(b, 'b.bin', object('b.bin', 10_000_000));
        clock = 3_601_000;
        data.objectProgress(b, 'b.bin', 3_000_000);
        expect(data.overallProgress().bytesPerSecond).toBe(3_000_000);
    });

    it('drops the rate when the last listing, not an object, settles the panel', () => {
        const f = descriptor('f/', true);
        data.addItem(f);
        data.objectListed(f, 'f/1.bin');
        data.objectStarted(f, 'f/1.bin', object('f/1.bin', 4_000_000));
        clock = 2000;
        data.objectProgress(f, 'f/1.bin', 2_000_000);
        data.objectCompleted(f, 'f/1.bin');
        expect(data.overallProgress().bytesPerSecond).toBe(2_000_000);

        data.listingDone('b1', 'f/');
        expect(data.overallProgress().bytesPerSecond).toBeNull();
    });

    it('does not count a retried part twice', () => {
        const a = descriptor('a.bin');
        data.addItem(a);
        data.objectStarted(a, 'a.bin', object('a.bin', 10_000_000));
        clock = 1200;
        data.objectProgress(a, 'a.bin', 2_000_000);
        data.objectProgress(a, 'a.bin', 1_000_000);
        clock = 2000;
        data.objectProgress(a, 'a.bin', 2_000_000);

        expect(data.overallProgress().bytesPerSecond).toBe(2_000_000);
    });
});

describe('TransferProgressData, failures and new batches', () => {
    const descriptor = (key: string): any => ({
        batchId: 'b1',
        sourceStorageDescriptor: { connectionId: 'c1', rootId: 'src' },
        destinationStorageDescriptor: { connectionId: 'c2', rootId: 'dst' },
        destinationPrefix: 'target/',
        copyMoveItemsHandle: { action: 'copy', sourceItem: { id: key, name: key, isFolder: false, size: 10 } },
    });

    // A refusal answers the same however often it is asked; Retry would go round in a circle.
    it('leaves a failure retrying cannot fix out of Retry, and says what to check', () => {
        const data = new TransferProgressData();
        const a = descriptor('a.txt');
        const b = descriptor('b.txt');
        data.addItem(a);
        data.addItem(b);
        data.objectFailed(a, 'a.txt', { message: 'Access Denied', $metadata: { httpStatusCode: 403 } });
        data.objectFailed(b, 'b.txt', new Error('Network error'));

        expect(data.retryableCount()).toBe(1);
        expect(data.filesProgress[0].errorMessage).toBe('Access denied — check bucket permissions');
        expect(data.filesProgress[1].errorMessage).toBe('Network error');
    });

    it('marks a retried row as retrying until it settles', () => {
        const data = new TransferProgressData();
        const a = descriptor('a.txt');
        data.addItem(a);
        data.objectFailed(a, 'a.txt', new Error('Network error'));

        data.retryAllFailed();
        expect(data.filesProgress[0].retrying).toBe(true);

        data.objectCompleted(a, 'a.txt');
        expect(data.filesProgress[0].retrying).toBe(false);
    });

    // What finished drops away when the next batch starts; what failed stays to be dealt with.
    it('drops what the last batch finished when a new one starts, and keeps its failures', () => {
        const data = new TransferProgressData();
        let at = 1000;
        data.now = () => at;
        const done = descriptor('done.txt');
        const failed = descriptor('failed.txt');
        data.addItem(done);
        data.addItem(failed);
        data.objectCompleted(done, 'done.txt');
        data.objectFailed(failed, 'failed.txt', new Error('Network error'));
        at += 60_000;

        data.addItem(descriptor('next.txt'));

        expect(data.filesProgress.map(row => row.name)).toEqual(['failed.txt', 'next.txt']);
    });

    // A skip settles before the next item of the same paste arrives, and the panel then looks
    // idle; clearing on that would leave a paste of three skipped files reporting one.
    it('keeps rows that settled a moment ago, as the same batch\'s', () => {
        const data = new TransferProgressData();
        let at = 1000;
        data.now = () => at;
        const first = descriptor('a.txt');
        data.addItem(first);
        data.objectCompleted(first, 'a.txt', true);
        at += 5;

        data.addItem(descriptor('b.txt'));

        expect(data.filesProgress.map(row => row.name)).toEqual(['a.txt', 'b.txt']);
    });

    it('keeps every row while the batch is still running', () => {
        const data = new TransferProgressData();
        const done = descriptor('done.txt');
        data.addItem(done);
        data.addItem(descriptor('running.txt'));
        data.objectCompleted(done, 'done.txt');

        data.addItem(descriptor('next.txt'));

        expect(data.filesProgress.length).toBe(3);
    });

    it('counts a lone object as one, until it fails', () => {
        const data = new TransferProgressData();
        const a = descriptor('a.txt');
        data.addItem(a);
        expect(data.singleObject()).toBe(true);

        data.objectFailed(a, 'a.txt', new Error('Network error'));
        expect(data.singleObject()).toBe(false);
    });

    it('tells the panel about a reading without re-emitting the rows', () => {
        const data = new TransferProgressData();
        const a = descriptor('a.txt');
        data.addItem(a);
        data.objectStarted(a, 'a.txt', { key: 'a.txt', bucket: 'src', size: 10, lastModified: '' });
        let rows = 0;
        let readings = 0;
        data.fileProgressChange.subscribe(() => rows++);
        data.bytes$.subscribe(() => readings++);
        rows = 0;

        data.objectProgress(a, 'a.txt', 5);

        expect(readings).toBe(1);
        expect(rows).toBe(0);
    });
});

describe('TransferProgressData, review fixes', () => {
    const descriptor = (key: string): any => ({
        batchId: 'b1',
        destinationStorageDescriptor: { connectionId: 'c2', rootId: 'dst' },
        destinationPrefix: 'target/',
        copyMoveItemsHandle: { action: 'copy', sourceItem: { id: key, name: key, isFolder: false, size: 0 } },
    });

    // Nothing was written, so "Copied" would claim otherwise.
    it('titles a lone skipped object as skipped, and lists it', () => {
        const data = new TransferProgressData();
        const a = descriptor('a.txt');
        data.addItem(a);
        data.objectCompleted(a, 'a.txt', true);

        expect(data.title()).toBe('Skipped a.txt: already at the destination');
        expect(data.singleObject()).toBe(false);
    });

    it('counts no bytes of a failed object as moved', () => {
        const data = new TransferProgressData();
        const a = descriptor('a.txt');
        const b = descriptor('b.txt');
        data.addItem(a);
        data.addItem(b);
        data.objectStarted(a, 'a.txt', { key: 'a.txt', bucket: 's', size: 0, lastModified: '' });
        data.objectStarted(b, 'b.txt', { key: 'b.txt', bucket: 's', size: 0, lastModified: '' });
        data.objectProgress(a, 'a.txt', 80);
        data.objectProgress(b, 'b.txt', 5);
        data.objectFailed(a, 'a.txt', new Error('Network error'));

        expect(data.overallProgress().movedBytes).toBe(5);
    });
});

describe('TransferProgressData, folder titles', () => {
    it('gives a folder its slash in the title', () => {
        const data = new TransferProgressData();
        data.addItem({
            batchId: 'b1',
            destinationStorageDescriptor: { connectionId: 'c', rootId: 'bucket' },
            destinationPrefix: 'archive/',
            copyMoveItemsHandle: { action: 'copy', sourceItem: { id: 'docs/', name: 'docs', isFolder: true } },
        } as any);
        expect(data.title()).toBe('Copying docs/ to archive/');
    });
});
