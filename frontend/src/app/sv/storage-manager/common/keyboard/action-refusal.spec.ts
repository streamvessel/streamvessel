import { ConnectionScope } from '../connection-scope';
import { ExplorerItem, parentOf } from '../explorer-item';
import { PlacePermission } from '../access-level';
import { effectiveCapabilities } from '../../connectors/capabilities';
import { FAKE_CAPABILITIES, fakeConnector } from '../../connectors/testing/fake-connector';
import { ActionFacts, actionRefusal, changeDenial, PlaceCaps, readOnlyReasonAt, rowCaps, writeControlsShown } from './action-refusal';
import { ARCHIVE_READ_ONLY } from '../archive/archive-path';
import { ActionRow } from './action-target';

const SCOPE: ConnectionScope = { connectionId: 'c', rootId: 'b' };

function file(id: string, permission?: PlacePermission): ExplorerItem {
    return { id, parentId: parentOf(id), displayPath: id, name: id.split('/').pop()!, isFolder: false,
        extension: 'txt', permission };
}

function folder(id: string): ExplorerItem {
    return { id, parentId: parentOf(id), displayPath: id, name: id.replace(/\/$/, ''), isFolder: true, extension: '' };
}

const row = (item: ExplorerItem, parentPermission?: PlacePermission): ActionRow => ({ item, parentPermission });

describe('actionRefusal', () => {
    let facts: ActionFacts;

    beforeEach(() => {
        facts = {
            scope: SCOPE,
            caps: effectiveCapabilities(FAKE_CAPABILITIES, {}),
            connectorCaps: effectiveCapabilities(FAKE_CAPABILITIES, {}),
            held: null,
            destination: { id: 'docs/', level: undefined, name: 'docs', readOnlyReason: '' },
            deletesForGood: false,
        };
    });

    it('lets every action run on plain rows with the clipboard full', () => {
        facts.held = { storageDescriptor: SCOPE, items: [file('z.txt')], action: 'copy' };
        for (const action of ['selectAll', 'rename', 'delete', 'copy', 'cut', 'paste', 'properties', 'newFolder', 'search',
            'upload', 'download', 'refresh'] as const) {
            expect(actionRefusal(action, [row(file('a.txt'))], facts), action).toBeNull();
        }
    });

    it('deletes for good only where the connector has such a delete', () => {
        expect(actionRefusal('deleteForGood', [row(file('a.txt'))], facts)).toContain('Only items on This PC');
        facts.deletesForGood = true;
        expect(actionRefusal('deleteForGood', [row(file('a.txt'))], facts)).toBeNull();
    });

    it('refuses quietly without a bucket, except search, which says why', () => {
        facts.scope = { connectionId: 'c', rootId: '' };
        expect(actionRefusal('rename', [row(file('a.txt'))], facts)).toBe('');
        expect(actionRefusal('search', [], facts)).toBe('Choose a bucket first.');
    });

    it('renames exactly one row, and only where the levels allow it', () => {
        expect(actionRefusal('rename', [row(file('a.txt')), row(file('b.txt'))], facts))
            .toBe('Select one item to rename.');
        expect(actionRefusal('rename', [row(file('a.txt', 'FULL'), 'READ')], facts))
            .toBe('You have read only access to the folder it is in');
        expect(actionRefusal('rename', [row(folder(''))], facts))
            .toBe('The top folder of a connection cannot be renamed');
        facts.caps = { ...facts.caps, rename: false };
        expect(actionRefusal('rename', [row(file('a.txt'))], facts)).toBe('This connection cannot rename items.');
    });

    it('deletes and cuts only what the levels allow, and never the top folder', () => {
        const rows = [row(file('a.txt')), row(file('b.txt', 'READ'))];
        expect(actionRefusal('delete', rows, facts)).toBe('You have read only access to the selected items');
        expect(actionRefusal('cut', rows, facts)).toBe('You have read only access to the selected items');
        expect(actionRefusal('delete', [row(folder(''))], facts))
            .toBe('The top folder of a connection cannot be deleted.');
        expect(actionRefusal('cut', [row(folder(''))], facts)).toBe('The top folder of a connection cannot be moved.');
    });

    it('copies a read-only row, but not the top folder', () => {
        expect(actionRefusal('copy', [row(file('a.txt', 'READ'))], facts)).toBeNull();
        expect(actionRefusal('copy', [row(folder(''))], facts)).toBe('The top folder of a connection cannot be copied.');
        facts.caps = { ...facts.caps, copy: false };
        expect(actionRefusal('copy', [row(file('a.txt'))], facts)).toBe('This connection cannot copy items.');
    });

    it('copies to another pane as Copy does, and moves there as Cut does', () => {
        expect(actionRefusal('copyToPane', [row(file('a.txt', 'READ'))], facts)).toBeNull();
        expect(actionRefusal('copyToPane', [row(folder(''))], facts)).toBe('The top folder of a connection cannot be copied.');
        expect(actionRefusal('moveToPane', [row(file('a.txt', 'READ'))], facts))
            .toBe('You have read only access to the selected items');
        expect(actionRefusal('moveToPane', [row(folder(''))], facts)).toBe('The top folder of a connection cannot be moved.');
        facts.caps = { ...facts.caps, copy: false, move: false };
        expect(actionRefusal('copyToPane', [row(file('a.txt'))], facts)).toBe('This connection cannot copy items.');
        expect(actionRefusal('moveToPane', [row(file('a.txt'))], facts)).toBe('This connection cannot move items.');
        expect(actionRefusal('focusPane', [], facts)).toBeNull();
    });

    it('pastes only into a writable folder, with something held that this connection can take', () => {
        expect(actionRefusal('paste', [], facts)).toBe('Copy or cut something first.');
        facts.held = { storageDescriptor: SCOPE, items: [file('z.txt')], action: 'move' };
        facts.connectorCaps = { ...facts.connectorCaps, move: false };
        expect(actionRefusal('paste', [], facts)).toBe('What you copied cannot be pasted here.');
        facts.held = { storageDescriptor: SCOPE, items: [file('z.txt')], action: 'copy' };
        facts.connectorCaps = { ...facts.connectorCaps, copy: false };
        expect(actionRefusal('paste', [], facts)).toBe('What you copied cannot be pasted here.');
        facts.destination = { id: 'docs/', level: 'READ', name: 'docs', readOnlyReason: '' };
        expect(actionRefusal('paste', [], facts)).toBe('You have read only access to docs');
    });

    it('pastes whatever the selected rows withdraw', () => {
        facts.held = { storageDescriptor: SCOPE, items: [file('z.txt')], action: 'copy' };
        facts.caps = { ...facts.caps, copy: false, move: false };
        expect(actionRefusal('paste', [row(file('a.txt'))], facts)).toBeNull();
    });

    it('never deletes, copies or cuts the top folder of a scoped connection', () => {
        facts.scope = { ...SCOPE, rootPrefix: 'team' };
        const top = row(folder('team/'));
        const mixed = [row(file('team/a.txt')), top];
        expect(actionRefusal('delete', [top], facts)).toBe('The top folder of a connection cannot be deleted.');
        expect(actionRefusal('copy', [top], facts)).toBe('The top folder of a connection cannot be copied.');
        expect(actionRefusal('cut', [top], facts)).toBe('The top folder of a connection cannot be moved.');
        expect(actionRefusal('delete', mixed, facts)).toBe('The top folder of a connection cannot be deleted.');
        expect(actionRefusal('copy', mixed, facts)).toBe('The top folder of a connection cannot be copied.');
        expect(actionRefusal('cut', mixed, facts)).toBe('The top folder of a connection cannot be moved.');
        expect(actionRefusal('delete', [row(file('team/a.txt'))], facts)).toBeNull();
    });

    it('makes a folder only where it can write', () => {
        facts.destination = { id: 'docs/', level: 'READ', name: 'docs', readOnlyReason: '' };
        expect(actionRefusal('newFolder', [], facts)).toBe('You have read only access to docs');
        facts.destination = { id: 'docs/', level: 'WRITE', name: 'docs', readOnlyReason: '' };
        expect(actionRefusal('newFolder', [], facts)).toBeNull();
    });

    // A place no grant makes writable (a Zoom folder at FULL, an archive) answers with its own reason,
    // before the level's, for both keys; the toolbar leaves both out there (writeControlsShown).
    it('makes no folder and pastes nothing where the place never takes a write, whatever the level', () => {
        const reason = 'This Zoom connection is read-only. Make changes in Zoom itself.';
        facts.destination = { id: '2026/', level: 'FULL', name: '2026', readOnlyReason: reason };
        facts.held = { storageDescriptor: SCOPE, items: [file('z.txt')], action: 'copy' };
        expect(actionRefusal('newFolder', [], facts)).toBe(reason);
        expect(actionRefusal('paste', [], facts)).toBe(reason);
        facts.held = null;
        expect(actionRefusal('paste', [], facts), 'even with nothing held').toBe(reason);
        facts.destination = { id: '2026/', level: 'READ', name: '2026', readOnlyReason: reason };
        expect(actionRefusal('newFolder', [], facts), 'before the level').toBe(reason);
    });

    it('shows properties for one file only', () => {
        expect(actionRefusal('properties', [row(folder('docs/'))], facts)).toBe('Properties are shown for files only.');
        expect(actionRefusal('properties', [row(file('a.txt')), row(file('b.txt'))], facts))
            .toBe('Select one item to see its properties.');
        facts.caps = { ...facts.caps, properties: false };
        expect(actionRefusal('properties', [row(file('a.txt'))], facts))
            .toBe('This connection has no properties to show.');
    });

    it('uploads only where it can write, as New folder does', () => {
        facts.destination = { id: 'docs/', level: 'READ', name: 'docs', readOnlyReason: '' };
        expect(actionRefusal('upload', [], facts)).toBe('You have read only access to docs');
        facts.destination = { id: 'docs/', level: 'WRITE', name: 'docs', readOnlyReason: 'This folder is read-only.' };
        expect(actionRefusal('upload', [], facts)).toBe('This folder is read-only.');
    });

    it('downloads only where the connection can', () => {
        facts.caps = { ...facts.caps, download: false };
        expect(actionRefusal('download', [row(file('a.txt'))], facts)).toBe('This connection cannot download items.');
    });

    it('refreshes any folder, but nothing before a bucket is chosen', () => {
        expect(actionRefusal('refresh', [], facts)).toBeNull();
        expect(actionRefusal('refresh', [], { ...facts, scope: { connectionId: 'c', rootId: '' } })).toBe('');
    });

    it('searches only where the connection can', () => {
        facts.caps = { ...facts.caps, search: 'none' };
        expect(actionRefusal('search', [], facts)).toBe('This connection cannot be searched.');
    });
});

describe('rowCaps', () => {
    it('narrows the connector by every row and keeps share and search', () => {
        const connector = fakeConnector();
        connector.itemCapabilities.mockImplementation((item: ExplorerItem) => item.id === 'b.txt' ? { rename: false } : {});

        const caps = rowCaps(connector, [file('a.txt'), file('b.txt')]);

        expect(caps.rename).toBe(false);
        expect(caps.delete).toBe(true);
        expect(caps.search).toBe(FAKE_CAPABILITIES.search);
        expect(rowCaps(connector, [file('a.txt')]).rename).toBe(true);
    });
});

describe('changeDenial', () => {
    it('names the weakest level among the items, or nothing', () => {
        expect(changeDenial([file('a.txt'), file('b.txt', 'WRITE')], SCOPE))
            .toBe('You have read and write access to the selected items');
        expect(changeDenial([file('a.txt')], { ...SCOPE, permission: 'READ' }))
            .toBe('You have read only access to the selected items');
        expect(changeDenial([file('a.txt', 'FULL')], SCOPE)).toBe('');
    });
});

describe('writeControlsShown', () => {
    const place = (writable: boolean): PlaceCaps => ({ caps: effectiveCapabilities(FAKE_CAPABILITIES, {}), writable });
    const neverWrites = () => {
        const connector = fakeConnector();
        connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, write: false });
        return connector;
    };

    it('shows them on a connector that writes, greyed or not by the level', () => {
        expect(writeControlsShown(place(true), fakeConnector(), true)).toBe(true);
        expect(writeControlsShown(place(true), fakeConnector(), false)).toBe(true);
    });

    it('leaves them out of a place that takes no writes, such as an archive', () => {
        expect(writeControlsShown(place(false), fakeConnector(), true)).toBe(false);
    });

    it('leaves them out where a connector that never writes would otherwise allow them (Zoom, FULL rows)', () => {
        expect(writeControlsShown(place(true), neverWrites(), true)).toBe(false);
    });

    it('keeps them, greyed by the level, on a connector that never writes and says READ (GitHub)', () => {
        expect(writeControlsShown(place(true), neverWrites(), false)).toBe(true);
    });
});

describe('readOnlyReasonAt', () => {
    const connector = (write: boolean, folderWrite?: false) => {
        const fake = fakeConnector();
        fake.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, write });
        fake.itemCapabilities.mockReturnValue(folderWrite === false ? { write: false } : {});
        return fake;
    };

    it('names a connector that never writes, whatever the folder', () => {
        expect(readOnlyReasonAt(connector(false), { ...SCOPE, connector: 'zoom' }, '2026/'))
            .toBe('This Zoom connection is read-only. Make changes in Zoom itself.');
        expect(readOnlyReasonAt(connector(false), { ...SCOPE, connector: 'github' }, 'src/'))
            .toBe('This GitHub connection is read-only. Make changes in GitHub itself.');
        expect(readOnlyReasonAt(connector(false), { ...SCOPE, connector: 'public' }, ''), 'a public link has no type name').toBe('This connection is read-only.');
        const link = connector(false);
        (link as any).readOnlyPlace = 'Shared with you to view and download';
        expect(readOnlyReasonAt(link, { ...SCOPE, connector: 'public' }, ''), 'a connector\'s own words win').toBe('Shared with you to view and download');
    });

    it('gives the archive reason where the folder takes no writes', () => {
        expect(readOnlyReasonAt(connector(true, false), SCOPE, 'site.zip!/css/')).toBe(ARCHIVE_READ_ONLY);
        expect(readOnlyReasonAt(connector(true, false), SCOPE, 'locked/'), 'never the archive advice outside one').toBe('This folder is read-only.');
    });

    it('has none where a write could land, or with no connector yet', () => {
        expect(readOnlyReasonAt(connector(true), SCOPE, 'photos/')).toBe('');
        expect(readOnlyReasonAt(undefined, SCOPE, 'photos/')).toBe('');
    });
});
