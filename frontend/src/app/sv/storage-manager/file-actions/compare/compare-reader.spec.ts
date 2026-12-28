import { NgZone } from '@angular/core';
import { firstValueFrom, of, throwError } from 'rxjs';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { ExplorerItem } from '../../common/explorer-item';
import { BrowserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';
import { compareSide } from './compare-side';
import { readSide } from './compare-reader';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';

const SD = { connectionId: 'c', rootId: 'b' };
const zone = new NgZone({ enableLongStackTrace: false });

function file(name: string, size?: number): ExplorerItem {
    const extension = name.includes('.') ? name.split('.').pop()! : '';
    return { id: name, parentId: '', name, displayPath: name, isFolder: false, extension, size };
}
const encode = (value: string) => new TextEncoder().encode(value);

describe('readSide', () => {
    it('reads a known text file whole and decodes it', async () => {
        const connector = fakeConnector();
        connector.readFile.mockReturnValue(of({ bytes: encode('a: 1\n') }));
        const read = await firstValueFrom(readSide(connector, compareSide(SD, file('c.yaml', 5)), zone));
        expect(read).toEqual(expect.objectContaining({ kind: 'text', text: 'a: 1\n', encoding: 'utf-8' }));
        expect(connector.readFile).toHaveBeenCalledWith(SD, 'c.yaml');
    });

    it('calls an unknown name with NULs bytes, and a known kind that is not text bytes', async () => {
        const connector = fakeConnector();
        connector.readFile.mockReturnValue(of({ bytes: Uint8Array.from([1, 0, 2]) }));
        expect((await firstValueFrom(readSide(connector, compareSide(SD, file('blob', 3)), zone))).kind).toBe('bytes');
        connector.readFile.mockReturnValue(of({ bytes: encode('PNG') }));
        expect((await firstValueFrom(readSide(connector, compareSide(SD, file('a.png', 3)), zone))).kind).toBe('bytes');
    });

    it('reads the download where readFile is refused (Drive) or re-encoded (GitHub\'s text path)', async () => {
        const stored = Uint8Array.from([0x89, 0x50, 0x9a]);
        const download = () => of(new Blob([stored]).stream());
        const refused = fakeConnector();
        refused.readFile.mockReturnValue(throwError(() => new UnsupportedByConnector('readFile', 'drive')));
        refused.downloadStream.mockImplementation(download);
        const reencoded = fakeConnector();
        reencoded.readFile.mockReturnValue(of({ bytes: encode('\uFFFDP\uFFFD'), reencoded: true }));
        reencoded.downloadStream.mockImplementation(download);
        for (const connector of [refused, reencoded]) {
            const read = await firstValueFrom(readSide(connector, compareSide(SD, file('a.png', 3)), zone));
            expect(read).toEqual({ kind: 'bytes', bytes: stored });
            expect(connector.downloadStream).toHaveBeenCalledWith(SD, 'a.png');
        }
    });

    it('reads nothing of a file over the guard', async () => {
        const connector = fakeConnector();
        const read = await firstValueFrom(readSide(connector, compareSide(SD, file('big.txt', 11)), zone, 10));
        expect(read).toEqual({ kind: 'too-large' });
        expect(connector.readFile).not.toHaveBeenCalled();
    });

    it('calls a side too large when it reads larger than listed, as an LFS pointer is', async () => {
        const connector = fakeConnector();
        connector.readFile.mockReturnValue(of({ bytes: encode('x'.repeat(11)) }));
        expect(await firstValueFrom(readSide(connector, compareSide(SD, file('a.txt', 5)), zone, 10)))
            .toEqual({ kind: 'too-large', listedSizeWrong: true });
    });

    it('reads an unknown size up to the guard and one byte more, never cutting it short', async () => {
        const connector = fakeConnector();
        connector.readHead!.mockReturnValue(of(new Blob(['x'.repeat(11)])));
        expect(await firstValueFrom(readSide(connector, compareSide(SD, file('a.txt')), zone, 10))).toEqual({ kind: 'too-large' });
        expect(connector.readHead).toHaveBeenCalledWith(SD, 'a.txt', 11);
        connector.readHead!.mockReturnValue(of(new Blob(['short'])));
        expect(await firstValueFrom(readSide(connector, compareSide(SD, file('a.txt')), zone, 10)))
            .toEqual(expect.objectContaining({ kind: 'text', text: 'short' }));
    });

    it('reads a lone .gz through viewAs, by its inner file and with no stored size', async () => {
        const connector = fakeConnector();
        connector.viewAs!.mockReturnValue({ id: 'app.log.gz!/app.log', extension: 'log' });
        connector.readHead!.mockReturnValue(of(new Blob(['line\n'])));
        const read = await firstValueFrom(readSide(connector, compareSide(SD, file('app.log.gz', 3)), zone));
        expect(read.kind).toBe('text');
        expect(connector.readHead).toHaveBeenCalledWith(SD, 'app.log.gz!/app.log', expect.any(Number));
        expect(connector.readFile).not.toHaveBeenCalled();
    });

    it('does not read a file the connector withholds from viewing', async () => {
        const connector = fakeConnector();
        connector.itemCapabilities.mockReturnValue({ view: false });
        expect((await firstValueFrom(readSide(connector, compareSide(SD, file('a.txt', 1)), zone))).kind).toBe('unread');
    });

    it('hands a read the browser refused to the remedy, and names a missing file', async () => {
        const connector = fakeConnector();
        const failure = new BrowserReadBlocked(SD, 'a.txt', 'https://b/a.txt');
        connector.readFile.mockReturnValue(throwError(() => failure));
        expect(await firstValueFrom(readSide(connector, compareSide(SD, file('a.txt', 1)), zone))).toEqual({ kind: 'blocked', failure });
        connector.readFile.mockReturnValue(throwError(() => ({ status: 404 })));
        expect(await firstValueFrom(readSide(connector, compareSide(SD, file('a.txt', 1)), zone)))
            .toEqual({ kind: 'failed', reason: 'This file no longer exists' });
    });

    it('reads outside the Angular zone and answers inside it', async () => {
        const connector = fakeConnector();
        let readInside: boolean | undefined;
        connector.readFile.mockImplementation(() => { readInside = NgZone.isInAngularZone(); return of({ bytes: encode('x') }); });
        let answeredInside: boolean | undefined;
        await new Promise<void>(resolve => zone.run(() => readSide(connector, compareSide(SD, file('a.txt', 1)), zone)
            .subscribe(() => { answeredInside = NgZone.isInAngularZone(); resolve(); })));
        expect(readInside).toBe(false);
        expect(answeredInside).toBe(true);
    });
});
