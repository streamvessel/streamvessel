import { ConnectionShare } from '../../service/dto/connection-share';
import { S3Connection } from '../../service/dto/S3Connection';
import { SharingFilter, filterSharingRows, sharingConnectionOptions, sharingCountLabel, toSharingRows, } from './share-row-model';

const share = (over: Partial<ConnectionShare> = {}): ConnectionShare => ({
    shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io',
    bucket: 'media', keyPrefix: 'reports/', permission: 'WRITE', createdAt: '2026-08-26T10:00:00',
    notifiedAt: null, notifyStatus: 'PENDING', acceptedAt: null, ...over,
});

const connection = (over: Partial<S3Connection> = {}): S3Connection => ({
    connectionId: 'c1', connectionName: 'Acme production',
    accessKey: '', secretKey: '', serviceEndpoint: '', ...over,
});

describe('toSharingRows', () => {
    it('badges the rows that hold history, and no row from a backend that sends none', () => {
        const rows = toSharingRows([
            share({ shareId: 'a', recipientEmail: 'a@acme.io', history: 'NONE' }),
            share({ shareId: 'b', recipientEmail: 'b@acme.io', history: 'SEE' }),
            share({ shareId: 'c', recipientEmail: 'c@acme.io', permission: 'FULL', history: 'PURGE' }),
            share({ shareId: 'd', recipientEmail: 'd@acme.io' }),
        ], [connection()]);
        expect(rows.map(row => row.historyBadge?.label ?? null))
            .toEqual([null, 'History', 'History, delete for good', null]);
    });

    it('joins a share to its connection name', () => {
        const rows = toSharingRows([share()], [connection()]);
        expect(rows[0].connectionName).toBe('Acme production');
    });

    it('still renders a share whose connection is missing, with a fallback that carries the id', () => {
        const rows = toSharingRows([share({ connectionId: 'gone-id' })], [connection()]);
        expect(rows.length).toBe(1);
        expect(rows[0].connectionName).toContain('gone-id');
    });

    it('sorts by connection name, then by recipient email, case-insensitively', () => {
        const rows = toSharingRows([
            share({ shareId: 's1', connectionId: 'c2', recipientEmail: 'zoe@acme.io' }),
            share({ shareId: 's2', connectionId: 'c1', recipientEmail: 'BOB@acme.io' }),
            share({ shareId: 's3', connectionId: 'c1', recipientEmail: 'alice@acme.io' }),
        ], [
            connection({ connectionId: 'c1', connectionName: 'alpha' }),
            connection({ connectionId: 'c2', connectionName: 'Beta' }),
        ]);
        expect(rows.map(r => r.shareId)).toEqual(['s3', 's2', 's1']);
    });

    it('breaks ties on identical connection and recipient by shareId', () => {
        const rows = toSharingRows([
            share({ shareId: 's9', connectionId: 'c1', recipientEmail: 'bob@acme.io' }),
            share({ shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io' }),
        ], [connection()]);
        expect(rows.map(r => r.shareId)).toEqual(['s1', 's9']);
    });

    it('dims every row after the first of each connection run', () => {
        const rows = toSharingRows([
            share({ shareId: 's1', connectionId: 'c1', recipientEmail: 'alice@acme.io' }),
            share({ shareId: 's2', connectionId: 'c1', recipientEmail: 'bob@acme.io' }),
            share({ shareId: 's3', connectionId: 'c2', recipientEmail: 'carol@acme.io' }),
        ], [
            connection({ connectionId: 'c1', connectionName: 'alpha' }),
            connection({ connectionId: 'c2', connectionName: 'beta' }),
        ]);
        expect(rows.map(r => r.dimConnection)).toEqual([false, true, false]);
    });

    it('groups dimming by connectionId, not by display name, since two connections can share a name', () => {
        const rows = toSharingRows([
            share({ shareId: 's1', connectionId: 'c1', recipientEmail: 'alice@acme.io' }),
            share({ shareId: 's2', connectionId: 'c2', recipientEmail: 'bob@acme.io' }),
        ], [
            connection({ connectionId: 'c1', connectionName: 'same-name' }),
            connection({ connectionId: 'c2', connectionName: 'same-name' }),
        ]);
        expect(rows.map(r => r.dimConnection)).toEqual([false, false]);
    });

    it('keeps each connection contiguous when two connections share a display name', () => {
        const rows = toSharingRows([
            share({ shareId: 's1', connectionId: 'c1', recipientEmail: 'alice@acme.io' }),
            share({ shareId: 's2', connectionId: 'c2', recipientEmail: 'bob@acme.io' }),
            share({ shareId: 's3', connectionId: 'c1', recipientEmail: 'carol@acme.io' }),
        ], [
            connection({ connectionId: 'c1', connectionName: 'same-name' }),
            connection({ connectionId: 'c2', connectionName: 'same-name' }),
        ]);
        expect(rows.map(r => r.connectionId)).toEqual(['c1', 'c1', 'c2']);
        expect(rows.map(r => r.dimConnection)).toEqual([false, true, false]);
    });

    it('does not mutate the input arrays', () => {
        const shares = [
            share({ shareId: 's2', connectionId: 'c1', recipientEmail: 'zoe@acme.io' }),
            share({ shareId: 's1', connectionId: 'c1', recipientEmail: 'alice@acme.io' }),
        ];
        const connections = [connection()];
        const sharesCopy = [...shares];
        const connectionsCopy = [...connections];

        toSharingRows(shares, connections);

        expect(shares).toEqual(sharesCopy);
        expect(connections).toEqual(connectionsCopy);
    });
});

describe('filterSharingRows', () => {

    const rows = () => toSharingRows([
        share({ shareId: 's1', connectionId: 'c1', recipientEmail: 'ann@acme.io', bucket: 'media', keyPrefix: 'reports/' }),
        share({ shareId: 's2', connectionId: 'c1', recipientEmail: 'bob@other.io', bucket: 'media', keyPrefix: 'invoices/' }),
        share({ shareId: 's3', connectionId: 'c2', recipientEmail: 'carol@acme.io', bucket: 'archive', keyPrefix: '' }),
    ], [
        connection({ connectionId: 'c1', connectionName: 'Acme production' }),
        connection({ connectionId: 'c2', connectionName: 'Beta staging' }),
    ]);

    const ids = (filter: Partial<SharingFilter>) => filterSharingRows(rows(), { text: '', connectionId: null, ...filter }).map(r => r.shareId);

    it('keeps every row when nothing is filtered', () => {
        expect(ids({})).toEqual(['s1', 's2', 's3']);
    });

    it('matches on the recipient email', () => {
        expect(ids({ text: 'bob' })).toEqual(['s2']);
    });

    it('matches on the connection name', () => {
        expect(ids({ text: 'beta' })).toEqual(['s3']);
    });

    it('matches on the scope path the table shows', () => {
        expect(ids({ text: 'invoices' })).toEqual(['s2']);
        expect(ids({ text: 's3://archive' })).toEqual(['s3']);
    });

    it('matches the whole-connection scope by the words the table shows', () => {
        const wide = toSharingRows([share({ shareId: 's4', connectionId: 'c1', bucket: '', keyPrefix: '' })], [connection({ connectionId: 'c1', connectionName: 'Acme production' })]);

        expect(filterSharingRows(wide, { text: 'whole connection', connectionId: null }).length).toBe(1);
    });

    it('ignores case on both the query and the row', () => {
        const mixed = toSharingRows([
            share({ shareId: 's1', connectionId: 'c1', recipientEmail: 'ANN@Acme.IO', bucket: 'Media', keyPrefix: 'Reports/' }),
        ], [connection({ connectionId: 'c1', connectionName: 'ACME Production' })]);

        expect(filterSharingRows(mixed, { text: 'ann', connectionId: null }).length).toBe(1);
        expect(filterSharingRows(mixed, { text: 'acme production', connectionId: null }).length).toBe(1);
        expect(filterSharingRows(mixed, { text: 'media/reports', connectionId: null }).length).toBe(1);
        expect(ids({ text: 'BOB' })).toEqual(['s2']);
    });

    it('ignores whitespace around the query', () => {
        expect(ids({ text: '  bob  ' })).toEqual(['s2']);
        expect(ids({ text: '   ' })).toEqual(['s1', 's2', 's3']);
    });

    it('narrows to one connection', () => {
        expect(ids({ connectionId: 'c2' })).toEqual(['s3']);
    });

    it('narrows on connection id, not on the display name two connections can share', () => {
        const twins = toSharingRows([
            share({ shareId: 's1', connectionId: 'c1', recipientEmail: 'ann@acme.io' }),
            share({ shareId: 's2', connectionId: 'c2', recipientEmail: 'bob@acme.io' }),
        ], [
            connection({ connectionId: 'c1', connectionName: 'same-name' }),
            connection({ connectionId: 'c2', connectionName: 'same-name' }),
        ]);

        expect(filterSharingRows(twins, { text: '', connectionId: 'c2' }).map(r => r.shareId)).toEqual(['s2']);
    });

    it('requires both the text and the connection to match', () => {
        expect(ids({ text: 'ann', connectionId: 'c1' })).toEqual(['s1']);
        expect(ids({ text: 'carol', connectionId: 'c1' })).toEqual([]);
    });

    it('undims the first surviving row of a connection whose run head was filtered out', () => {
        const before = toSharingRows([
            share({ shareId: 's1', connectionId: 'c1', recipientEmail: 'ann@alpha.io' }),
            share({ shareId: 's2', connectionId: 'c1', recipientEmail: 'bob@team.io' }),
            share({ shareId: 's3', connectionId: 'c2', recipientEmail: 'carol@team.io' }),
        ], [
            connection({ connectionId: 'c1', connectionName: 'Acme production' }),
            connection({ connectionId: 'c2', connectionName: 'Beta staging' }),
        ]);
        expect(before.map(r => r.dimConnection)).toEqual([false, true, false]);

        const kept = filterSharingRows(before, { text: 'team', connectionId: null });

        expect(kept.map(r => r.shareId)).toEqual(['s2', 's3']);
        expect(kept.map(r => r.dimConnection)).toEqual([false, false]);
        expect(filterSharingRows(before, { text: 'bob', connectionId: null })
            .map(r => r.dimConnection)).toEqual([false]);
    });

    it('leaves the rows it was given untouched', () => {
        const source = rows();
        const snapshot = source.map(r => ({ ...r }));

        filterSharingRows(source, { text: 'bob', connectionId: null });

        expect(source).toEqual(snapshot);
    });
});

describe('sharingConnectionOptions', () => {
    it('offers every connection that has a grant, by name, behind an all-connections choice', () => {
        const rows = toSharingRows([
            share({ shareId: 's1', connectionId: 'c2' }),
            share({ shareId: 's2', connectionId: 'c1' }),
            share({ shareId: 's3', connectionId: 'c1' }),
        ], [
            connection({ connectionId: 'c1', connectionName: 'Zeta' }),
            connection({ connectionId: 'c2', connectionName: 'Alpha' }),
            connection({ connectionId: 'c3', connectionName: 'Never shared' }),
        ]);

        expect(sharingConnectionOptions(rows)).toEqual([
            { label: 'All connections', value: null },
            { label: 'Alpha', value: 'c2' },
            { label: 'Zeta', value: 'c1' },
        ]);
    });

    it('offers one entry per connection even when two carry the same name', () => {
        const rows = toSharingRows([
            share({ shareId: 's1', connectionId: 'c1' }),
            share({ shareId: 's2', connectionId: 'c2' }),
        ], [
            connection({ connectionId: 'c1', connectionName: 'same-name' }),
            connection({ connectionId: 'c2', connectionName: 'same-name' }),
        ]);

        expect(sharingConnectionOptions(rows).map(o => o.value)).toEqual([null, 'c1', 'c2']);
    });
});

describe('sharingCountLabel', () => {
    it('states the plain total when the filter hides nothing', () => {
        expect(sharingCountLabel(4, 4)).toBe('4 grants');
        expect(sharingCountLabel(0, 0)).toBe('0 grants');
    });

    it('counts what is shown against the total once the filter bites', () => {
        expect(sharingCountLabel(2, 4)).toBe('2 of 4 grants');
        expect(sharingCountLabel(1, 4)).toBe('1 of 4 grants');
        expect(sharingCountLabel(0, 4)).toBe('0 of 4 grants');
    });

    it('says grant, not grants, when there is only one to begin with', () => {
        expect(sharingCountLabel(1, 1)).toBe('1 grant');
        expect(sharingCountLabel(0, 1)).toBe('0 of 1 grant');
    });
});
