import { firstValueFrom } from 'rxjs';
import { DesktopDefaultApp } from './desktop-default-app';

describe('DesktopDefaultApp', () => {
    let opened: Array<[string, string | Uint8Array, string]>;
    let cancelled: string[];
    let report: (id: string, copied: number) => void;
    let stopped: number;
    let answer: () => Promise<void>;

    beforeEach(() => {
        opened = [];
        cancelled = [];
        stopped = 0;
        answer = () => Promise.resolve();
        (window as any).electronAPI = {
            defaultApp: {
                open: (id: string, source: string | Uint8Array, name: string) => { opened.push([id, source, name]); return answer(); },
                cancel: (id: string) => { cancelled.push(id); },
                onProgress: (callback: typeof report) => { report = callback; return () => { stopped++; }; },
            },
        };
    });

    afterEach(() => {
        delete (window as any).electronAPI;
    });

    it('is available only where the preload offers it', () => {
        expect(new DesktopDefaultApp().available).toBe(true);
        delete (window as any).electronAPI;
        expect(new DesktopDefaultApp().available).toBe(false);
    });

    it('hands a link to the main process, and the bytes of a file read here, which reports nothing', async () => {
        const copied: number[] = [];
        answer = () => { report(opened.at(-1)![0], 5); return Promise.resolve(); };
        await firstValueFrom(new DesktopDefaultApp().open('https://bucket.example/a.png', 'a.png'));
        await firstValueFrom(new DesktopDefaultApp().open(new Blob(['hello']), 'b.png', n => copied.push(n)));

        expect(opened[0].slice(1)).toEqual(['https://bucket.example/a.png', 'a.png']);
        expect(new TextDecoder().decode(opened[1][1] as Uint8Array)).toBe('hello');
        expect(opened[1][2]).toBe('b.png');
        expect(copied).toEqual([]);
        expect(cancelled).toEqual([]);
        expect(stopped).toBe(2);
    });

    it('reports its own copy\'s progress and no other\'s, and cancels it when unsubscribed', async () => {
        answer = () => new Promise(() => undefined);
        const copied: number[] = [];
        const sub = new DesktopDefaultApp().open('https://bucket.example/a.png', 'a.png', n => copied.push(n)).subscribe();
        await vi.waitFor(() => expect(opened.length).toBe(1));

        report('another', 5);
        report(opened[0][0], 7);
        sub.unsubscribe();

        expect(copied).toEqual([7]);
        expect(cancelled).toEqual([opened[0][0]]);
        expect(stopped).toBe(1);
    });

    it('fails with the main process\'s reason', async () => {
        answer = () => Promise.reject(new Error('No application'));
        await expect(firstValueFrom(new DesktopDefaultApp().open('https://x.example/a.png', 'a.png'))).rejects.toThrowError('No application');
        expect(cancelled).toEqual([]);
    });
});
