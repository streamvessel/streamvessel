import { DestroyRef, Inject, Injectable, InjectionToken } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BehaviorSubject, combineLatest, distinctUntilChanged, map, Observable } from 'rxjs';
import { updatePreset } from '@primeuix/themes';
import type { BrandingService } from '../../service/server-config/branding.service';
import { ServerConfigStateService } from '../../service/server-config/server-config-state.service';
import { Branding, brandingOf, sentPrimary } from '../../service/server-config/branding';
import { PrimaryTheme, primaryTheme, SchemeSteps } from '../../service/server-config/brand-colour';
import { darkFillPreset, STREAM_VESSEL_DARK_FILL, STREAM_VESSEL_DARK_PRIMARY, STREAM_VESSEL_PRIMARY } from '../../service/primeng-theme';
import { setMonacoSelectionColour } from '../../service/monaco-theme';
import { setProviderName } from '../../service/server-config/provider-name';

/**
 * The app's own primary colour: indigo's scale, 600/700/800 under white text in the light scheme
 * (as the preset sets it), Lara's 400/300/200 in the dark scheme, and the preset's dark fill.
 */
export const STREAM_VESSEL_PRIMARY_THEME: Parameters<PrimaryPainter>[0] = {
    shades: STREAM_VESSEL_PRIMARY,
    light: { color: '600', hoverColor: '700', activeColor: '800' },
    dark: { color: '400', hoverColor: '300', activeColor: '200' },
    darkPrimary: STREAM_VESSEL_DARK_PRIMARY,
    darkFill: STREAM_VESSEL_DARK_FILL,
};

/** Replaces PrimeNG's primary colour at runtime; a token so specs need not repaint the page. */
export type PrimaryPainter = (theme: Pick<PrimaryTheme, 'light' | 'dark' | 'darkPrimary' | 'darkFill'> & { shades: object }) => void;

export const PRIMARY_PAINTER = new InjectionToken<PrimaryPainter>('PRIMARY_PAINTER', {
    providedIn: 'root',
    factory: () => theme => {
        setMonacoSelectionColour(theme.darkPrimary);
        updatePreset({
            semantic: {
                primary: theme.shades,
                colorScheme: {
                    light: { primary: tokensOf(theme.light) },
                    dark: { primary: tokensOf(theme.dark) },
                },
            },
        }, darkFillPreset(theme.darkFill));
    },
});

function tokensOf(steps: SchemeSteps): Record<keyof SchemeSteps, string> {
    return {
        color: `{primary.${steps.color}}`,
        hoverColor: `{primary.${steps.hoverColor}}`,
        activeColor: `{primary.${steps.activeColor}}`,
    };
}

/** The CSS variable a provider's accent colour is set on, for the few places that show it. */
export const ACCENT_VARIABLE = '--sv-brand-accent';

/**
 * A provider's dedicated install shows the provider's name, logo and colours and a "Back to
 * console" link. This is the one reader of that branding: the topbar and the sign-in page read
 * `branding`, and `start()` (an app initializer) puts the colours and the name on the page as the
 * server's answer arrives or changes. Without branding everything is Stream Vessel's own, exactly
 * as before.
 *
 * A logo the browser fails to load is reported through `logoFailed` and then left out, so the
 * name (or Stream Vessel's own logo) shows in its place rather than a broken image.
 */
@Injectable()
export class EeBrandingService implements BrandingService {

    readonly branding$: Observable<Branding | null>;

    /** Logos the browser could not load, by URL: a broken one is never drawn again this session. */
    private readonly failedLogos$ = new BehaviorSubject<ReadonlySet<string>>(new Set());
    /** What the page carries now, so a change of answer puts back exactly what was there. */
    private applied: Branding | null = null;
    /** A primary colour already reported as unreadable, so the console hears of it once. */
    private warnedPrimary: string | null = null;
    private readonly originalTitle: string;

    constructor(
        private store: ServerConfigStateService,
        @Inject(DOCUMENT) private document: Document,
        @Inject(PRIMARY_PAINTER) private paint: PrimaryPainter,
        private destroyRef: DestroyRef,
    ) {
        this.branding$ = combineLatest([store.state$, this.failedLogos$]).pipe(
            map(() => this.branding),
            distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        );
        this.originalTitle = document.title;
    }

    /** Read per use: the answer arrives after startup on a packaged app and changes with the server. */
    get branding(): Branding | null {
        const branding = brandingOf(this.store.state);
        if (branding?.logoUrl && this.failedLogos$.value.has(branding.logoUrl)) {
            return { ...branding, logoUrl: null };
        }
        return branding;
    }

    /** The browser could not load this logo: show the name (or the app's own logo) instead. */
    logoFailed(url: string): void {
        if (!url || this.failedLogos$.value.has(url)) return;
        this.failedLogos$.next(new Set([...this.failedLogos$.value, url]));
    }

    start(): void {
        this.branding$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(branding => this.apply(branding));
    }

    private apply(branding: Branding | null): void {
        this.warnIfUnreadable(branding);
        // For the sentences that name who to contact (a federated connection's errors).
        setProviderName(branding?.name ?? null);
        const before = this.applied;
        if (!branding && !before) {
            // Every install but a provider's: the page stays exactly as the app draws it.
            return;
        }
        if ((branding?.primary ?? null) !== (before?.primary ?? null)) {
            this.paint(branding?.primary ? primaryTheme(branding.primary)! : STREAM_VESSEL_PRIMARY_THEME);
        }
        const root = this.document.documentElement;
        if (branding?.accent) {
            root.style.setProperty(ACCENT_VARIABLE, branding.accent);
        } else {
            root.style.removeProperty(ACCENT_VARIABLE);
        }
        this.document.title = branding?.name ?? this.originalTitle;
        this.applied = branding;
    }

    /** Says once why a provider's primary colour is not shown: the deployer reads the console. */
    private warnIfUnreadable(branding: Branding | null): void {
        const sent = sentPrimary(this.store.state);
        if (sent && !branding?.primary && sent !== this.warnedPrimary) {
            this.warnedPrimary = sent;
            console.warn(`Branding: the primary colour ${sent} is not used: no shade of it keeps text readable `
                + '(WCAG AA, 4.5:1) in both the light and the dark scheme. Stream Vessel\'s own colour is shown instead.');
        }
    }
}
