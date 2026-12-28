import { TestBed } from '@angular/core/testing';
import { DOCUMENT } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { COLOR_SCHEME_HINT_KEY, COLOR_SCHEME_KEY, ColorSchemeService, DARK_MODE_CLASS, monacoTheme } from './color-scheme.service';
import { KeyValueStorage } from './runtime/key-value-storage';
import { FakeKeyValueStorage } from './runtime/testing/fake-key-value-storage';

describe('ColorSchemeService', () => {
    let storage: FakeKeyValueStorage;
    let systemDark: boolean;
    let systemListeners: ((event: {
        matches: boolean;
    }) => void)[];
    let root: HTMLElement;
    let pageStorage: Map<string, string>;

    function create(): ColorSchemeService {
        return TestBed.inject(ColorSchemeService);
    }

    /** Lets the store's read after a change event answer. */
    function settle(): Promise<void> {
        return new Promise(resolve => setTimeout(resolve));
    }

    function systemChangesTo(dark: boolean): void {
        systemDark = dark;
        systemListeners.forEach(listener => listener({ matches: dark }));
    }

    beforeEach(() => {
        storage = new FakeKeyValueStorage();
        systemDark = false;
        systemListeners = [];
        root = document.createElement('html');
        pageStorage = new Map();
        const media = {
            get matches() { return systemDark; },
            addEventListener: (_: string, listener: (event: {
                matches: boolean;
            }) => void) => systemListeners.push(listener),
            removeEventListener: () => undefined,
        };
        const fakeDocument = {
            documentElement: root,
            defaultView: {
                matchMedia: () => media,
                localStorage: {
                    getItem: (key: string) => pageStorage.get(key) ?? null,
                    setItem: (key: string, value: string) => pageStorage.set(key, value),
                },
            },
        };
        TestBed.configureTestingModule({
            providers: [
                { provide: KeyValueStorage, useValue: storage },
                { provide: DOCUMENT, useValue: fakeDocument },
            ],
        });
    });

    it('follows the system by default', async () => {
        systemDark = true;
        const scheme = create();
        await scheme.hydrate();

        expect(scheme.setting).toBe('system');
        expect(root.classList).toContain(DARK_MODE_CLASS);

        systemChangesTo(false);
        expect(root.classList).not.toContain(DARK_MODE_CLASS);
        systemChangesTo(true);
        expect(root.classList).toContain(DARK_MODE_CLASS);
    });

    it('applies the stored setting when it hydrates, whatever the system says', async () => {
        storage.store.set(COLOR_SCHEME_KEY, 'dark');
        const scheme = create();
        await scheme.hydrate();

        expect(root.classList).toContain(DARK_MODE_CLASS);
        expect(scheme.dark).toBe(true);
        systemChangesTo(true);
        systemChangesTo(false);
        expect(root.classList).toContain(DARK_MODE_CLASS);
    });

    it('keeps Light against a dark system', async () => {
        systemDark = true;
        storage.store.set(COLOR_SCHEME_KEY, 'light');
        const scheme = create();
        await scheme.hydrate();

        expect(root.classList).not.toContain(DARK_MODE_CLASS);
        expect(await firstValueFrom(scheme.dark$)).toBe(false);
    });

    it('ignores a stored value it does not know', async () => {
        storage.store.set(COLOR_SCHEME_KEY, 'sepia');
        const scheme = create();
        await scheme.hydrate();

        expect(scheme.setting).toBe('system');
    });

    it('stores a choice and applies it at once', async () => {
        const scheme = create();
        await scheme.hydrate();

        await scheme.set('dark');

        expect(storage.store.get(COLOR_SCHEME_KEY)).toBe('dark');
        expect(root.classList).toContain(DARK_MODE_CLASS);

        await scheme.set('light');
        expect(root.classList).not.toContain(DARK_MODE_CLASS);
    });

    it('follows a choice made in another tab', async () => {
        const scheme = create();
        await scheme.hydrate();

        storage.store.set(COLOR_SCHEME_KEY, 'dark');
        storage.changes$.next({ key: COLOR_SCHEME_KEY, value: 'dark' });
        await settle();
        expect(scheme.setting).toBe('dark');
        expect(root.classList).toContain(DARK_MODE_CLASS);

        storage.store.delete(COLOR_SCHEME_KEY);
        storage.changes$.next({ key: COLOR_SCHEME_KEY, value: undefined });
        await settle();
        expect(scheme.setting).toBe('system');
    });

    it('is not turned back by the late report of its own earlier write (the extension echoes them)', async () => {
        const scheme = create();
        await scheme.hydrate();

        await scheme.set('dark');
        await scheme.set('light');
        // chrome.storage reports this page's writes too, and the report of Dark lands after Light.
        storage.changes$.next({ key: COLOR_SCHEME_KEY, value: 'dark' });
        expect(root.classList).not.toContain(DARK_MODE_CLASS);
        await settle();

        expect(scheme.setting).toBe('light');
        expect(root.classList).not.toContain(DARK_MODE_CLASS);
    });

    it('is not turned back by a read of the store that answers after a newer choice', async () => {
        const scheme = create();
        await scheme.hydrate();
        let answer!: (value: unknown) => void;
        vi.spyOn(storage, 'get').mockReturnValue(new Promise(resolve => answer = resolve));

        // Dark was chosen; its report starts a read, and Light is chosen before the read answers.
        storage.changes$.next({ key: COLOR_SCHEME_KEY, value: 'dark' });
        await scheme.set('light');
        answer('dark');
        await settle();

        expect(scheme.setting).toBe('light');
        expect(root.classList).not.toContain(DARK_MODE_CLASS);
    });

    it('keeps the copy\'s scheme when the store cannot be read', async () => {
        pageStorage.set(COLOR_SCHEME_HINT_KEY, 'dark');
        vi.spyOn(storage, 'get').mockRejectedValue(new Error('store unavailable'));
        const scheme = create();
        await scheme.hydrate();

        expect(scheme.setting).toBe('dark');
        expect(root.classList).toContain(DARK_MODE_CLASS);
    });

    it('starts from the copy the boot script reads, before the store answers, and keeps it current', async () => {
        pageStorage.set(COLOR_SCHEME_HINT_KEY, 'dark');
        storage.store.set(COLOR_SCHEME_KEY, 'dark');
        const scheme = create();

        expect(scheme.setting).toBe('dark');
        expect(root.classList).toContain(DARK_MODE_CLASS);

        await scheme.hydrate();
        await scheme.set('light');
        expect(pageStorage.get(COLOR_SCHEME_HINT_KEY)).toBe('light');
    });

    it('takes the store\'s word over a copy left behind', async () => {
        pageStorage.set(COLOR_SCHEME_HINT_KEY, 'dark');
        const scheme = create();
        await scheme.hydrate();

        expect(scheme.setting).toBe('system');
        expect(root.classList).not.toContain(DARK_MODE_CLASS);
        expect(pageStorage.get(COLOR_SCHEME_HINT_KEY)).toBe('system');
    });

    it('keeps a choice for the session when the store refuses it', async () => {
        const scheme = create();
        await scheme.hydrate();
        vi.spyOn(storage, 'set').mockRejectedValue(new Error('QuotaExceededError'));

        await expect(scheme.set('dark')).resolves.not.toThrow();
        expect(root.classList).toContain(DARK_MODE_CLASS);
    });

    it('puts Monaco on the scheme, and again for an editor created later', async () => {
        const setTheme = vi.fn();
        (globalThis as {
            monaco?: unknown;
        }).monaco = { editor: { setTheme } };
        try {
            const scheme = create();
            await scheme.hydrate();
            await scheme.set('dark');
            expect(setTheme).toHaveBeenCalledWith('sv-dark');

            setTheme.mockClear();
            scheme.applyToMonaco();
            expect(setTheme).toHaveBeenCalledTimes(1);
            expect(setTheme).toHaveBeenCalledWith('sv-dark');
        }
        finally {
            delete (globalThis as {
                monaco?: unknown;
            }).monaco;
        }
    });

    it('names Monaco\'s theme for each scheme', () => {
        expect(monacoTheme(true)).toBe('sv-dark');
        expect(monacoTheme(false)).toBe('sv-light');
    });
});
