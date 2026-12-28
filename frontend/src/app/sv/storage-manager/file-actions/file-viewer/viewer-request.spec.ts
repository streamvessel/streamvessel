import { fakeConnector } from '../../connectors/testing/fake-connector';
import { ExplorerItem } from '../../common/explorer-item';
import { canEditShown, editDenial, viewableSiblings, viewEventFor, viewerPathLabel } from './viewer-request';

describe('viewer-request', () => {
    const sd = { connectionId: 'c', rootId: 'b' };
    const item: ExplorerItem = {
        id: 'a/x.txt', parentId: 'a/', displayPath: 'a/x.txt', name: 'x.txt', isFolder: false,
        extension: 'txt', permission: 'FULL', size: 12, lastModified: '2026-10-01T00:00:00Z',
    };

    describe('viewEventFor', () => {
        it('views the item itself, at its own level, with what the listing knew about it', () => {
            expect(viewEventFor(fakeConnector(), sd, item)).toEqual({
                storageDescriptor: sd, key: 'a/x.txt', extension: 'txt', mode: 'byExtension',
                permission: 'FULL', name: 'x.txt', size: 12, lastModified: '2026-10-01T00:00:00Z', parentId: 'a/', item,
            });
        });

        it('asks for editing only when told to', () => {
            expect(viewEventFor(fakeConnector(), sd, item, true).edit).toBe(true);
            expect(viewEventFor(fakeConnector(), sd, item).edit).toBeUndefined();
        });

        it('views what the connector shows in its place read-only, saying why, whatever the item allows', () => {
            const connector = fakeConnector();
            connector.viewAs.mockReturnValue({ id: 'logs/app.log.gz!/app.log', extension: 'log' });

            const event = viewEventFor(connector, sd, { ...item, name: 'app.log.gz' }, true);

            expect(event).toEqual(expect.objectContaining({
                key: 'logs/app.log.gz!/app.log', extension: 'log', mode: 'byExtension',
                readOnlyReason: expect.stringContaining('decompressed from app.log.gz'),
            }));
            expect(event.permission).toBeUndefined();
            expect(event.edit).toBeUndefined();
        });

        // A 1 MB .gz can expand to hundreds: its own size would wave it past the text guard.
        it('gives what is shown in an archive\'s place no size, since the archive\'s says nothing of it', () => {
            const connector = fakeConnector();
            connector.viewAs.mockReturnValue({ id: 'logs/app.log.gz!/app.log', extension: 'log' });

            expect(viewEventFor(connector, sd, item).size).toBeUndefined();
        });

        // Read-only because of where it is, which "You have read only access" misreads as a missing right.
        it('says a file inside an archive is read-only because it is inside it', () => {
            const inside = { ...item, id: 'archives/source-bundle.zip!/etl/job.py', name: 'job.py', permission: 'READ' as const };

            const connector = fakeConnector();
            connector.itemCapabilities.mockReturnValue({ write: false, editText: false });

            const event = viewEventFor(connector, sd, inside);

            expect(event.readOnlyReason).toBe('Inside source-bundle.zip · read-only');
            expect(editDenial(event)).toBe('Inside source-bundle.zip · read-only');
            expect(canEditShown({ ...event, storageDescriptor: { ...sd, permission: 'FULL' } })).toBe(false);
            expect(viewEventFor(fakeConnector(), sd, item).readOnlyReason).toBeUndefined();
        });

        it('keeps a file read-only where editing is withdrawn, whatever level its row carries', () => {
            const connector = fakeConnector();
            connector.capabilities.mockReturnValue({ ...connector.capabilities(), editText: false });

            const event = viewEventFor(connector, sd, { ...item, permission: 'FULL' as const });

            expect(event.readOnlyReason).toBe('This file can\'t be edited here');
            expect(canEditShown(event)).toBe(false);

            const perItem = fakeConnector();
            perItem.itemCapabilities.mockReturnValue({ editText: false });
            expect(viewEventFor(perItem, sd, item).readOnlyReason).toBe('This file can\'t be edited here');
        });

        // A public link: read-only by what the connector is, which the chip says and the editor does not repeat.
        it('takes the reason a read-only place gives, whatever level the row carries', () => {
            const connector = Object.assign(fakeConnector(), { readOnlyPlace: 'Shared with you to view and download' });

            const event = viewEventFor(connector, sd, { ...item, permission: 'FULL' as const }, true);

            expect(event.readOnlyReason).toBe('Shared with you to view and download');
            expect(event.readOnlyPlace).toBe(true);
            expect(canEditShown(event)).toBe(false);
            expect(viewEventFor(fakeConnector(), sd, item).readOnlyPlace).toBeUndefined();
        });

        // The connector says what is inside an archive: a WebDAV folder may be called `a.zip!`.
        it('leaves a file under an archive-like name editable where the connector withdraws nothing', () => {
            const plain = { ...item, id: 'shared/a.zip!/notes.txt', name: 'notes.txt' };

            expect(viewEventFor(fakeConnector(), sd, plain).readOnlyReason).toBeUndefined();
        });

        // The id of a scoped connection's item is already the absolute key: no conversion here.
        it('keys a scoped item by its absolute id', () => {
            const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' };
            expect(viewEventFor(fakeConnector(), scoped, { ...item, id: 'team/a/x.txt' }).key).toBe('team/a/x.txt');
        });
    });

    describe('viewerPathLabel', () => {
        it('shows a step into an archive, never its id syntax', () => {
            expect(viewerPathLabel(sd, { ...item, displayPath: 'archives/bundle.zip!/etl/job.py' }))
                .toBe('archives/bundle.zip › etl/job.py');
        });

        it('falls back to the scope-relative key when the item has no display path', () => {
            const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' };
            expect(viewerPathLabel(scoped, { ...item, id: 'team/a/x.txt', displayPath: '' })).toBe('a/x.txt');
        });
    });

    describe('viewableSiblings', () => {
        const other = { ...item, id: 'a/y.txt', name: 'y.txt' };

        it('skips a row whose View the connector withdraws, but never the item itself', () => {
            const connector = fakeConnector();
            connector.itemCapabilities.mockImplementation((row: ExplorerItem) => row.id === other.id ? { view: false } : {});

            expect(viewableSiblings(connector, [item, other], item)).toEqual({ items: [item], index: 0 });
            expect(viewableSiblings(connector, [item, other], other)).toEqual({ items: [item, other], index: 1 });
        });

        it('keeps the item even when the listing does not hold it', () => {
            expect(viewableSiblings(fakeConnector(), [other], item)).toEqual({ items: [item], index: 0 });
        });
    });
});
