import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, NgZone, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BehaviorSubject, Observable, distinctUntilChanged, filter } from 'rxjs';
import { KeyValueStorage } from './runtime/key-value-storage';
import { monacoGlobal } from '../utils/monaco-global';
import { MONACO_DARK_THEME, MONACO_LIGHT_THEME } from './monaco-theme';

/** What the user picked: a scheme, or whatever the operating system says. */
export type ColorSchemeSetting = 'light' | 'dark' | 'system';

export const COLOR_SCHEME_SETTINGS: readonly ColorSchemeSetting[] = ['light', 'dark', 'system'];

/** Where the setting is kept (`KeyValueStorage`, so every target and every tab shares it). */
export const COLOR_SCHEME_KEY = 'color_scheme';

/** The class the preset's dark scheme hangs on (`darkModeSelector` in primeng-theme.ts); src/assets/color-scheme-boot.js sets it too. */
export const DARK_MODE_CLASS = 'sv-dark-mode';

/**
 * A copy of the setting in the page's own `localStorage`, read before the app starts by
 * `src/assets/color-scheme-boot.js`, which sets the class before the first paint. `KeyValueStorage`
 * stays the setting's home: in the extension and the desktop app it cannot be read in time.
 */
export const COLOR_SCHEME_HINT_KEY = 'sv_color_scheme_hint';

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Monaco's theme for a scheme (both are the app's, monaco-theme.ts). An editor takes it as its first theme option. */
export function monacoTheme(dark: boolean): typeof MONACO_LIGHT_THEME | typeof MONACO_DARK_THEME {
    return dark ? MONACO_DARK_THEME : MONACO_LIGHT_THEME;
}

function isSetting(value: unknown): value is ColorSchemeSetting {
    return COLOR_SCHEME_SETTINGS.includes(value as ColorSchemeSetting);
}

function isDark(setting: ColorSchemeSetting, systemDark: boolean): boolean {
    return setting === 'dark' || (setting === 'system' && systemDark);
}

/**
 * The Light / Dark / System setting, and the one place that applies it: `.sv-dark-mode` on
 * `<html>`, and Monaco's theme, which is one for every editor on the page. System, the default,
 * follows `prefers-color-scheme` as it changes. The PDF frame and the logo read `dark$` / `dark`.
 */
@Injectable({ providedIn: 'root' })
export class ColorSchemeService {
    private readonly storage = inject(KeyValueStorage);
    private readonly document = inject(DOCUMENT);
    private readonly zone = inject(NgZone);
    private readonly destroyRef = inject(DestroyRef);
    private readonly media: MediaQueryList | undefined =
        this.document.defaultView?.matchMedia?.(DARK_QUERY);

    private currentSetting: ColorSchemeSetting = this.readHint();
    /** Counts reads of the store and local choices: a read that answers after either is stale. */
    private generation = 0;
    private systemDark = this.media?.matches ?? false;
    private readonly darkSubject = new BehaviorSubject<boolean>(isDark(this.currentSetting, this.systemDark));

    /** Whether the page is drawn dark now. */
    readonly dark$: Observable<boolean> = this.darkSubject.pipe(distinctUntilChanged());

    constructor() {
        this.dark$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(dark => {
            this.document.documentElement.classList.toggle(DARK_MODE_CLASS, dark);
            this.applyToMonaco();
        });

        // Both listen outside the zone: on web, every other tab's write to any key raises a
        // storage event, and only a change of the scheme may cost a change-detection pass.
        this.zone.runOutsideAngular(() => {
            const onSystemChange = (event: MediaQueryListEvent) => this.update(this.currentSetting, event.matches);
            this.media?.addEventListener?.('change', onSystemChange);
            this.destroyRef.onDestroy(() => this.media?.removeEventListener?.('change', onSystemChange));

            // Another tab, or the extension's other pages, changed it. The store is read again
            // rather than the event believed: chrome.storage also reports this page's own writes,
            // so after Dark then Light the late report of Dark would flick the page back. A read
            // that answers after a newer one, or after a choice, is dropped (`generation`).
            this.storage.onChangedWithPrefix(COLOR_SCHEME_KEY).pipe(
                filter(change => change.key === COLOR_SCHEME_KEY),
                takeUntilDestroyed(this.destroyRef),
            ).subscribe(() => void this.hydrate());
        });
    }

    /** Whether the page is drawn dark now, for what reads it once (an editor's first theme, the logo). */
    get dark(): boolean {
        return this.darkSubject.value;
    }

    get setting(): ColorSchemeSetting {
        return this.currentSetting;
    }

    /**
     * Puts Monaco's one global theme on the scheme. An editor calls it once it is created: Monaco
     * sets the global theme from the options an editor is created with, which may predate a change.
     */
    applyToMonaco(): void {
        monacoGlobal()?.editor.setTheme(monacoTheme(this.dark));
    }

    /** Reads the stored setting: before the first render, and again whenever the store reports a change. */
    async hydrate(): Promise<void> {
        const generation = ++this.generation;
        try {
            const stored = await this.storage.get<unknown>(COLOR_SCHEME_KEY);
            if (generation !== this.generation) {
                return;   // A newer read, or a choice made meanwhile, has the last word.
            }
            // The store is the setting's home; the hint only started the page.
            this.update(isSetting(stored) ? stored : 'system', this.systemDark);
        } catch {
            // A store that cannot be read leaves what the hint said, or System.
        }
    }

    /** Applies a choice at once and keeps it. A store that refuses it leaves it for this session. */
    set(setting: ColorSchemeSetting): Promise<void> {
        this.generation++;
        this.update(setting, this.systemDark);
        return this.storage.set(COLOR_SCHEME_KEY, setting).catch(() => undefined);
    }

    /** Applies a change, entering the zone only when there is one: the top bar shows both. */
    private update(setting: ColorSchemeSetting, systemDark: boolean): void {
        if (setting === this.currentSetting && systemDark === this.systemDark) {
            return;
        }
        if (setting !== this.currentSetting) {
            this.writeHint(setting);
        }
        this.zone.run(() => {
            this.currentSetting = setting;
            this.systemDark = systemDark;
            this.darkSubject.next(isDark(setting, systemDark));
        });
    }

    private readHint(): ColorSchemeSetting {
        try {
            const hint = this.document.defaultView?.localStorage?.getItem(COLOR_SCHEME_HINT_KEY);
            return isSetting(hint) ? hint : 'system';
        } catch {
            return 'system';   // Storage blocked: the boot script could not read it either.
        }
    }

    private writeHint(setting: ColorSchemeSetting): void {
        try {
            this.document.defaultView?.localStorage?.setItem(COLOR_SCHEME_HINT_KEY, setting);
        } catch {
            // Blocked or full: the next start may flash, nothing worse.
        }
    }
}
