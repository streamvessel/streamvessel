import { firstValueFrom, of } from 'rxjs';
import { fakeConnector } from './testing/fake-connector';
import { atVersion, versionMediaUrl } from './version-views';
import { UnsupportedByConnector } from '../service/dto/unsupported-by-connector';
import { ExplorerItem } from '../common/explorer-item';

describe('atVersion', () => {
    const scope = { connectionId: 'c1', rootId: 'bucket' };
    const version = { key: 'notes.txt', versionId: 'v1', label: 'Version from 21 Dec 2026, 09:00' };
    const ref = { key: 'notes.txt', versionId: 'v1' };
    const file: ExplorerItem = { id: 'notes.txt', parentId: '', name: 'notes.txt', displayPath: 'notes.txt', isFolder: false, extension: 'txt' };

    it('answers each of the viewer\'s reads of the file from its version', async () => {
        const connector = fakeConnector();
        connector.readVersion!.mockReturnValue(of({ bytes: new Uint8Array([1]) }));
        connector.versionStream!.mockReturnValue(of(new ReadableStream()));
        connector.versionLink!.mockImplementation((_scope, _ref, use) => of(`https://bucket/${use}`));
        connector.versionHead!.mockReturnValue(of(new Blob(['x'])));
        connector.versionProperties!.mockReturnValue(of({ metadata: [], userMetadata: [] }));
        const shown = atVersion(connector, version);

        await firstValueFrom(shown.readFile(scope, 'notes.txt'));
        await firstValueFrom(shown.downloadStream(scope, 'notes.txt'));
        await firstValueFrom(shown.readHead(scope, 'notes.txt', 8));
        await firstValueFrom(shown.getProperties(scope, 'notes.txt'));

        expect(await firstValueFrom(shown.mediaUrl(scope, 'notes.txt'))).toEqual({ presignedLink: 'https://bucket/media' });
        expect(await firstValueFrom(shown.streamingUrl(scope, 'notes.txt'))).toBe('https://bucket/media');
        expect(await firstValueFrom(shown.tabUrl(scope, 'notes.txt'))).toBe('https://bucket/tab');
        expect(await firstValueFrom(shown.saveUrl!(scope, 'notes.txt'))).toBe('https://bucket/download');
        expect(connector.readVersion).toHaveBeenCalledWith(scope, ref);
        expect(connector.versionHead).toHaveBeenCalledWith(scope, ref, 8);
        // None of them reaches the current file.
        expect(connector.readFile).not.toHaveBeenCalled();
        expect(connector.downloadStream).not.toHaveBeenCalled();
        expect(connector.mediaUrl).not.toHaveBeenCalled();
        expect(connector.saveUrl).not.toHaveBeenCalled();
    });

    it('reads the version here where the page cannot load its link, and saves it the same way', async () => {
        const connector = fakeConnector();
        connector.versionLink!.mockReturnValue(of(undefined));
        connector.versionStream!.mockImplementation(() => of(new Blob(['old']).stream()));
        const shown = atVersion(connector, version);

        const { presignedLink } = await firstValueFrom(shown.mediaUrl(scope, 'notes.txt'));
        // No link to save from: the downloader then reads downloadStream, which is the version's.
        expect(await firstValueFrom(shown.saveUrl!(scope, 'notes.txt'))).toBeUndefined();

        expect(presignedLink).toMatch(/^blob:/);
        expect(await (await fetch(presignedLink)).text()).toBe('old');
        URL.revokeObjectURL(presignedLink);
        expect(connector.versionStream).toHaveBeenCalledWith(scope, ref);
        expect(connector.saveUrl).not.toHaveBeenCalled();
    });

    // An SVG in a blob: URL would run its scripts on the app's origin if opened in a tab.
    it('reads an SVG version here into a data: URL, never an object URL', async () => {
        const connector = fakeConnector();
        connector.versionLink!.mockReturnValue(of(undefined));
        connector.versionStream!.mockImplementation(() => of(new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>']).stream()));

        const url = await firstValueFrom(versionMediaUrl(connector, scope, { key: 'logo.svg', versionId: 'v1' }));

        expect(url).toMatch(/^data:image\/svg\+xml/);
    });

    it('is read-only for the file, with the version as its reason', async () => {
        const shown = atVersion(fakeConnector(), version);

        expect(shown.readOnlyPlace).toBe('Version from 21 Dec 2026, 09:00 · read-only');
        expect(shown.itemCapabilities(file)).toEqual(expect.objectContaining({ editText: false, delete: false, history: false }));
        await expect(firstValueFrom(shown.writeFile(scope, 'notes.txt', new Blob(), 'txt'))).rejects.toThrow('cannot be changed');
    });

    it('refuses a read the connector cannot give for a version, rather than show the current file', async () => {
        const connector = fakeConnector();
        delete connector.readVersion;

        await expect(firstValueFrom(atVersion(connector, version).readFile(scope, 'notes.txt'))).rejects.toBeInstanceOf(UnsupportedByConnector);
        expect(connector.readFile).not.toHaveBeenCalled();
    });

    it('leaves every other file to the connector', async () => {
        const connector = fakeConnector();
        connector.readFile.mockReturnValue(of({ bytes: new Uint8Array() }));

        await firstValueFrom(atVersion(connector, version).readFile(scope, 'images/a.png'));

        expect(connector.readFile).toHaveBeenCalledWith(scope, 'images/a.png');
    });
});
