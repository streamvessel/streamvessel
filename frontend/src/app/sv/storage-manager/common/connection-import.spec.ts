import { ConnectionTypeEnum } from '../service/dto/S3Connection';
import { importSummary, readImportEntry } from './connection-import';

describe('readImportEntry', () => {
    const entry = { connectionName: 'Prod', accessKey: 'AK', secretKey: 'SK', serviceEndpoint: '' };

    it('takes a blank endpoint, which is AWS', () => {
        const read = readImportEntry(entry, 1);

        expect(read.kind).toBe('ready');
        expect(read.kind === 'ready' && read.connection.serviceEndpoint).toBe('');
        expect(read.kind === 'ready' && read.connection.type).toBe(ConnectionTypeEnum.local);
    });

    it('reads a missing endpoint as AWS too', () => {
        const { serviceEndpoint, ...noEndpoint } = entry;

        const read = readImportEntry(noEndpoint, 1);

        expect(read.kind === 'ready' && read.connection.serviceEndpoint).toBe('');
    });

    // What the form would have refused, a file cannot slip in.
    for (const serviceEndpoint of [9000, 'ht!tp://x', 'ftp://s3.example.com', 's3.example.com:99999']) {
        it(`refuses the endpoint ${JSON.stringify(serviceEndpoint)}`, () => {
            const read = readImportEntry({ ...entry, serviceEndpoint }, 1);

            expect(read).toEqual({ kind: 'refused', label: '"Prod"', reason: 'its service endpoint is not a valid address' });
        });
    }

    // The form refuses an IP address without path-style; turning it on is what the user would do.
    it('turns path-style on for an IP address endpoint', () => {
        const read = readImportEntry({ ...entry, serviceEndpoint: 'http://192.168.1.20:9000' }, 1);

        expect(read.kind === 'ready' && read.connection.pathStyle).toBe(true);
    });

    it('keeps the path-style choice of a host name', () => {
        const read = readImportEntry({ ...entry, serviceEndpoint: 'https://minio.example.com', pathStyle: false }, 1);

        expect(read.kind === 'ready' && read.connection.pathStyle).toBe(false);
    });

    it('names an entry by its position when it has no name', () => {
        expect(readImportEntry({ ...entry, connectionName: '' }, 3))
            .toEqual({ kind: 'refused', label: 'Entry 3', reason: 'it has no name' });
    });

    it('refuses an entry without both keys', () => {
        expect(readImportEntry({ ...entry, secretKey: ' ' }, 1))
            .toEqual({ kind: 'refused', label: '"Prod"', reason: 'its access key or secret key is missing' });
    });

    it('refuses something that is not a connection', () => {
        expect(readImportEntry('Prod', 2)).toEqual({ kind: 'refused', label: 'Entry 2', reason: 'it is not a connection' });
    });
});

describe('importSummary', () => {
    it('counts in words a person reads', () => {
        expect(importSummary(1, [])).toBe('Imported 1 connection.');
        expect(importSummary(3, [])).toBe('Imported 3 connections.');
    });

    it('escapes a name from the file, since the dialog renders HTML', () => {
        expect(importSummary(0, [{ label: '"<img src=x>"', reason: 'it has no name' }]))
            .toBe('Nothing was imported. Could not import 1: "&lt;img src=x&gt;": it has no name.');
    });

    it('lists each entry it could not import, with the reason', () => {
        expect(importSummary(0, [{ label: '"Prod"', reason: 'it has no name' }, { label: 'Entry 2', reason: 'it is not a connection' }]))
            .toBe('Nothing was imported. Could not import 2: "Prod": it has no name. Entry 2: it is not a connection.');
    });
});
