import {
    WITHOUT_TOKEN, actionLabel, chipsOf, defaultFilter, exportFilename, formatDay, parseDay,
    parseStoredFilter, toQuery, withoutChip, withoutNarrowing,
} from './audit-log-filter';

const NOW = new Date('2026-12-15T12:00:00.000Z');

describe('audit log filter', () => {

    describe('toQuery', () => {
        it('runs a preset up to now, with no end', () => {
            const query = toQuery({ ...defaultFilter(), preset: 'day' }, NOW);

            expect(query.from).toBe('2026-12-14T12:00:00.000Z');
            expect('to' in query).toBe(false);
        });

        it('defaults to the last 30 days', () => {
            expect(toQuery(defaultFilter(), NOW).from).toBe('2026-11-15T12:00:00.000Z');
        });

        it('runs a custom range from the first local midnight to the midnight after the last day', () => {
            const query = toQuery({ ...defaultFilter(), preset: 'custom', customFrom: '2026-12-01', customTo: '2026-12-03' }, NOW);

            expect(query.from).toBe(new Date(2026, 11, 1).toISOString());
            expect(query.to).toBe(new Date(2026, 11, 4).toISOString());
        });

        it('counts a custom range in UTC days when the rows are shown in UTC', () => {
            const query = toQuery({ ...defaultFilter(), preset: 'custom', customFrom: '2026-12-01', customTo: '2026-12-03' }, NOW, 'utc');

            expect(query.from).toBe('2026-12-01T00:00:00.000Z');
            expect(query.to).toBe('2026-12-04T00:00:00.000Z');
        });

        it('runs a custom range with no days as the last 30 days', () => {
            const query = toQuery({ ...defaultFilter(), preset: 'custom' }, NOW);

            expect(query.from).toBe('2026-11-15T12:00:00.000Z');
            expect(query.to).toBeUndefined();
        });

        it('carries every narrowing, trims the search and leaves empty ones out', () => {
            const query = toQuery({
                ...defaultFilter(), outcomes: ['ERROR'], actions: ['read_object'], tokenIds: ['t1', WITHOUT_TOKEN],
                connectionIds: ['c1'], bucket: 'photos', search: '  q4 ',
            }, NOW);

            expect(query).toEqual({
                from: '2026-11-15T12:00:00.000Z', outcomes: ['ERROR'], actions: ['read_object'],
                tokenIds: ['t1', 'none'], connectionIds: ['c1'], bucket: 'photos', search: 'q4',
            });
            expect(toQuery({ ...defaultFilter(), search: '   ' }, NOW).search).toBeUndefined();
        });
    });

    it('reads and writes local calendar days', () => {
        expect(parseDay('2026-02-03')).toEqual(new Date(2026, 1, 3));
        expect(parseDay('3 Feb')).toBeNull();
        expect(parseDay(null)).toBeNull();
        expect(formatDay(new Date(2026, 1, 3, 23, 59))).toBe('2026-02-03');
    });

    describe('chips', () => {
        const names = { tokens: { t1: 'laptop' }, connections: { c1: 'Backups' } };

        it('names each value, and says so when a name is unknown', () => {
            const chips = chipsOf({
                ...defaultFilter(), outcomes: ['REFUSED'], actions: ['list_objects'], tokenIds: ['t1', 'gone', WITHOUT_TOKEN],
                connectionIds: ['c1', 'c2'], bucket: 'photos', search: 'q4',
            }, names);

            expect(chips.map(chip => chip.label)).toEqual([
                'Result: Refused', 'Action: List objects', 'App: laptop', 'App: Unknown app', 'App: Made on the web',
                'Connection: Backups', 'Connection: Deleted connection', 'Bucket: photos', 'Contains: q4',
            ]);
        });

        it('removes one value at a time and keeps the range when clearing', () => {
            const filter = { ...defaultFilter(), preset: 'week' as const, tokenIds: ['t1', 't2'], bucket: 'b', search: 'x' };
            const [, second] = chipsOf(filter, names);

            expect(withoutChip(filter, second).tokenIds).toEqual(['t1']);
            expect(withoutChip(filter, { kind: 'bucket', value: 'b', label: '' }).bucket).toBeNull();
            expect(withoutChip(filter, { kind: 'search', value: 'x', label: '' }).search).toBe('');
            expect(withoutNarrowing(filter)).toEqual({ ...defaultFilter(), preset: 'week' });
        });
    });

    it('turns a tool name into words', () => {
        expect(actionLabel('read_object')).toBe('Read object');
        expect(actionLabel('trusted_redirect_uri_added')).toBe('Trusted redirect uri added');
        expect(actionLabel('')).toBe('');
    });

    it('names the download after its days: a custom range by its own, else UTC days ending today', () => {
        const query = { from: '2026-11-15T12:00:00.000Z', actions: [], outcomes: [], tokenIds: [], connectionIds: [] };

        expect(exportFilename(defaultFilter(), query, NOW)).toBe('activity-log_2026-11-15_2026-12-15.csv');
        expect(exportFilename({ ...defaultFilter(), preset: 'custom', customFrom: '2026-11-01', customTo: '2026-11-07' },
            { ...query, from: '2026-10-31T23:00:00.000Z', to: '2026-11-07T23:00:00.000Z' }, NOW))
            .toBe('activity-log_2026-11-01_2026-11-07.csv');
    });

    describe('parseStoredFilter', () => {
        it('reads back what was stored', () => {
            const filter = { ...defaultFilter(), preset: 'custom' as const, customFrom: '2026-12-01', customTo: '2026-12-02',
                outcomes: ['OK' as const], actions: ['a'], tokenIds: ['t'], connectionIds: ['c'], bucket: 'b', search: 's' };

            expect(parseStoredFilter(JSON.stringify(filter))).toEqual(filter);
        });

        it('answers the default for nothing or garbage, and drops values it does not know', () => {
            expect(parseStoredFilter(null)).toEqual(defaultFilter());
            expect(parseStoredFilter('{nope')).toEqual(defaultFilter());
            expect(parseStoredFilter(JSON.stringify({ preset: 'decade', outcomes: ['OK', 'MAYBE', 3], actions: 'x', bucket: '' })))
                .toEqual({ ...defaultFilter(), outcomes: ['OK'] });
        });
    });
});
