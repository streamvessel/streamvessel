import { DesktopDownloadsFolder } from './desktop-downloads-folder';

describe('DesktopDownloadsFolder', () => {
    let saves: Array<[
        string | Uint8Array,
        string
    ]>;

    beforeEach(() => {
        saves = [];
        (window as any).electronAPI = {
            downloads: { save: async (source: string | Uint8Array, path: string) => { saves.push([source, path]); } },
        };
    });

    afterEach(() => {
        delete (window as any).electronAPI;
    });

    it('is available, and needs no permission, where the preload offers it', async () => {
        const folder = new DesktopDownloadsFolder();
        expect(folder.available).toBe(true);
        expect(await folder.prepare()).toBe(true);
    });

    it('is not available under a preload that does not offer it', async () => {
        delete (window as any).electronAPI;
        const folder = new DesktopDownloadsFolder();
        expect(folder.available).toBe(false);
        expect(await folder.prepare()).toBe(false);
    });

    it('hands a link to the main process to fetch', async () => {
        await new DesktopDownloadsFolder().save('https://bucket.example/a.txt?X-Amz-Signature=s', 'photos/a.txt');
        expect(saves).toEqual([['https://bucket.example/a.txt?X-Amz-Signature=s', 'photos/a.txt']]);
    });

    it('sends the bytes of a blob link, which means nothing outside this page', async () => {
        const url = URL.createObjectURL(new Blob(['hello']));
        try {
            await new DesktopDownloadsFolder().save(url, 'a.txt');
        }
        finally {
            URL.revokeObjectURL(url);
        }
        expect(saves.length).toBe(1);
        expect(new TextDecoder().decode(saves[0][0] as Uint8Array)).toBe('hello');
        expect(saves[0][1]).toBe('a.txt');
    });

    it('rejects when the main process does', async () => {
        (window as any).electronAPI.downloads.save = async () => { throw new Error('The download failed (HTTP 403).'); };
        await expect(new DesktopDownloadsFolder().save('https://x.example/a', 'a')).rejects.toThrowError(/HTTP 403/);
    });
});
