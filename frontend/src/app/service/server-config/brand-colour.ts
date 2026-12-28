import { palette } from '@primeuix/themes';
import { DARK_SURFACE, DarkFill, ON_FILL } from '../primeng-theme';

/** WCAG AA for body text: what every primary-coloured label and link must reach. */
export const AA_CONTRAST = 4.5;

/** What the dark scheme draws primary colour on: the card. */
export const DARK_CARD = DARK_SURFACE[900];

/** WCAG's minimum for a control's boundary against what surrounds it. */
export const CONTROL_CONTRAST = 3;

type Shade = '50' | '100' | '200' | '300' | '400' | '500' | '600' | '700' | '800' | '900' | '950';
export type Shades = Record<Shade, string>;

/** The palette's steps each scheme draws its primary colour, hover and press with. */
export interface SchemeSteps {
    color: Shade;
    hoverColor: Shade;
    activeColor: Shade;
}

/**
 * A provider's primary colour as the app paints it: the 50–950 scale around it, and for each
 * scheme the steps that keep its text readable.
 */
export interface PrimaryTheme {
    shades: Shades;
    light: SchemeSteps;
    dark: SchemeSteps;
    /** The dark scheme's primary as hex, for what draws outside PrimeNG's tokens (Monaco's selection). */
    darkPrimary: string;
    /** A filled control in the dark scheme: white text on it, and the card around it. */
    darkFill: DarkFill;
}

/** The light scheme puts white text on its primary; the first of these that reaches AA is used. */
const LIGHT_STEPS: SchemeSteps[] = [
    { color: '600', hoverColor: '700', activeColor: '800' },
    { color: '700', hoverColor: '800', activeColor: '900' },
    { color: '800', hoverColor: '900', activeColor: '950' },
];

/** The dark scheme draws its primary on the dark card; the first of these that reaches AA is used. */
const DARK_STEPS: SchemeSteps[] = [
    { color: '400', hoverColor: '300', activeColor: '200' },
    { color: '300', hoverColor: '200', activeColor: '100' },
    { color: '200', hoverColor: '100', activeColor: '50' },
];

/**
 * The theme for a hex colour, or null when no step of its scale is readable in one of the
 * schemes: white text on it in the light scheme, or it on the dark card. A colour that fails is
 * not used at all, so a provider's choice never makes the app's buttons or links unreadable.
 * The first step tried is the one the app's own indigo uses (600 light, 400 dark); a darker or
 * lighter one is taken only where that one falls short.
 */
export function primaryTheme(hex: string): PrimaryTheme | null {
    const shades = palette(hex) as Shades;
    const light = LIGHT_STEPS.find(steps => contrastRatio(ON_FILL, shades[steps.color]) >= AA_CONTRAST);
    const dark = DARK_STEPS.find(steps => contrastRatio(shades[steps.color], DARK_CARD) >= AA_CONTRAST);
    return light && dark ? { shades, light, dark, darkPrimary: shades[dark.color], darkFill: darkFillOf(shades) } : null;
}

/** The fill's steps, lightest first: the deeper ones are its hover and press. */
const FILL_STEPS: Shade[] = ['500', '600', '700', '800', '900', '950'];

/**
 * The dark scheme's fill for a scale: the lightest step that keeps white text AA and stands out
 * from the card by a control's 3:1, else the lightest that keeps the text AA. One of those exists
 * whenever the light scheme found its steps, which run from 600 to 800.
 */
function darkFillOf(shades: Shades): DarkFill {
    const readable = FILL_STEPS.filter(step => contrastRatio(ON_FILL, shades[step]) >= AA_CONTRAST);
    const step = readable.find(s => contrastRatio(shades[s], DARK_CARD) >= CONTROL_CONTRAST) ?? readable[0];
    const at = (offset: number) => shades[FILL_STEPS[Math.min(FILL_STEPS.indexOf(step) + offset, FILL_STEPS.length - 1)]];
    return { background: at(0), hoverBackground: at(1), activeBackground: at(2) };
}

/** The WCAG contrast ratio of two hex colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
    const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (lighter + 0.05) / (darker + 0.05);
}

function luminance(hex: string): number {
    let digits = hex.replace('#', '');
    if (digits.length === 3) {
        digits = [...digits].map(d => d + d).join('');
    }
    const [r, g, b] = [0, 2, 4]
        .map(i => parseInt(digits.slice(i, i + 2), 16) / 255)
        .map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
