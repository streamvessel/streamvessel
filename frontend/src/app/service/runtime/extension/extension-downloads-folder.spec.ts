import type { Mock } from 'vitest';
import { ExtensionDownloadsFolder, portable } from './extension-downloads-folder';

describe('ExtensionDownloadsFolder', () => {
    let adapter: ExtensionDownloadsFolder;
    let originalPermissions: any;
    let originalDownloads: any;
    let listeners: ((delta: any) => void)[];
    let erasedListeners: ((id: number) => void)[];
    let downloads: {
        download: Mock;
        search: Mock;
        onChanged: any;
        onErased: any;
    };

    beforeEach(() => {
        originalPermissions = (chrome as any).permissions;
        originalDownloads = (chrome as any).downloads;
        listeners = [];
        erasedListeners = [];
        downloads = {
            download: vi.fn().mockResolvedValue(7),
            search: vi.fn().mockResolvedValue([{ id: 7, state: 'in_progress' }]),
            onChanged: {
                addListener: (l: any) => listeners.push(l),
                removeListener: (l: any) => listeners = listeners.filter(x => x !== l),
            },
            onErased: {
                addListener: (l: any) => erasedListeners.push(l),
                removeListener: (l: any) => erasedListeners = erasedListeners.filter(x => x !== l),
            },
        };
        (chrome as any).permissions = { request: vi.fn().mockResolvedValue(true) };
        (chrome as any).downloads = downloads;
        adapter = new ExtensionDownloadsFolder();
    });

    afterEach(() => {
        (chrome as any).permissions = originalPermissions;
        (chrome as any).downloads = originalDownloads;
    });

    const emit = (delta: any) => [...listeners].forEach(l => l(delta));
    const tick = () => new Promise(r => setTimeout(r, 0));

    // Optional, not required: a required one would disable the extension on update until accepted.
    it('asks for the optional downloads permission', async () => {
        expect(await adapter.prepare()).toBe(true);
        expect((chrome as any).permissions.request).toHaveBeenCalledWith({ permissions: ['downloads'] });
    });

    it('saves by path beside, never over, a file already there, and resolves once it is on disk', async () => {
        let done = false;
        const saved = adapter.save('https://signed/a', 'photos/2024/b.jpg').then(() => done = true);
        await tick();

        expect(downloads.download).toHaveBeenCalledWith({ url: 'https://signed/a', filename: 'photos/2024/b.jpg', conflictAction: 'uniquify', saveAs: false });
        emit({ id: 8, state: { current: 'complete' } });
        await tick();
        expect(done, 'another download finishing').toBe(false);

        emit({ id: 7, state: { current: 'complete' } });
        await saved;
        expect(listeners, 'the listener is let go').toEqual([]);
        expect(erasedListeners).toEqual([]);
    });

    // A dangerous file waits for the user; discarding it erases it without an interruption.
    it('rejects a download the user removed', async () => {
        const saved = adapter.save('https://signed/a', 'setup.exe');
        await tick();
        [...erasedListeners].forEach(l => l(7));

        await expect(saved).rejects.toThrowError(/removed/);
    });

    it('makes each part of the path a name Chrome takes, the least it can', async () => {
        const saved = adapter.save('https://signed/a', 'repo/.github/workflows/ci.yml');
        await tick();
        expect(vi.mocked(downloads.download).mock.lastCall[0].filename).toBe('repo/_github/workflows/ci.yml');
        emit({ id: 7, state: { current: 'complete' } });
        await saved;

        expect(portable('.gitignore')).toBe('_gitignore');
        expect(portable('~$budget.xlsx')).toBe('_$budget.xlsx');
        expect(portable('CON')).toBe('_CON');
        expect(portable('nul.txt')).toBe('_nul.txt');
        expect(portable('Shortcut.lnk')).toBe('Shortcut.lnk_');
        expect(portable('family\u200d.jpg')).toBe('family.jpg');
        expect(portable('report.pdf')).toBe('report.pdf');
    });

    it('rejects with the browser\'s reason when the download is interrupted', async () => {
        const saved = adapter.save('https://signed/a', 'a.txt');
        await tick();
        emit({ id: 7, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });

        await expect(saved).rejects.toThrowError(/NETWORK_FAILED/);
    });

    // A small file can be done before the listener is added; only the search then says so.
    it('resolves for a download that finished before it started listening', async () => {
        downloads.search.mockResolvedValue([{ id: 7, state: 'complete' }]);

        await expect(adapter.save('blob:x', 'a.txt')).resolves.not.toThrow();
    });
});
