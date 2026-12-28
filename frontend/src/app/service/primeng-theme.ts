import { definePreset } from '@primeuix/themes';
import Lara from '@primeuix/themes/lara';
import { PrimeNGConfigType } from 'primeng/config';

/** The text on a filled primary control, in both schemes and for every provider's colour. */
export const ON_FILL = '#ffffff';

/** What a filled primary control is drawn with in the dark scheme, hovered and pressed. */
export interface DarkFill {
    background: string;
    hoverBackground: string;
    activeBackground: string;
}

// The app's own dark fill: a deeper indigo than the text colour, under white (4.9:1, hover 6.3:1),
// so a filled control reads as the light scheme's button rather than a pale lilac under black.
// A provider's dedicated install swaps in one from its own colour (brand-colour.ts).
export const STREAM_VESSEL_DARK_FILL: DarkFill = {
    background: '#5b5ef0',
    hoverBackground: '{primary.600}',
    activeBackground: '{primary.700}',
};

// The dark scheme's greys. They are exported because two places cannot read the preset and copy
// them: the PDF frame (src/pdf-viewer/viewer.css) and the page's first-paint ground (styles.scss).
// primeng-theme.spec.ts holds both copies to these values.
export const DARK_SURFACE = {
    50: '#f3f5f8',
    100: '#e6e9ef',            // text: 14.3:1 on the card
    200: '#d4d8e1',
    300: '#b4bac8',
    400: '#8b93a5',            // muted text: 5.7:1 on the card, 6.2:1 on the page
    500: '#5f6779',
    600: '#434a59',
    700: '#2e3441',
    800: '#20252f',
    900: '#161a23',            // cards, dialogs, menus
    950: '#0d1017',            // the page
} as const;

// The light scheme's page, copied in styles.scss for the first paint like DARK_SURFACE's 950.
export const LIGHT_PAGE_BACKGROUND = '#eff3f8';

/**
 * The compare window's diff colours: a changed line blue with its changed words a deeper blue, an
 * added line a deep green and a removed one red, the code-review colours (GitHub's #1a7f37 and
 * #cf222e, #3fb950 and #f85149 in the dark), chosen over a lighter, yellower green. Hex, because
 * Monaco's themes take hex (`monaco-theme.ts`) and the window's own decorations read the same values
 * as `--p-diff-*`. Translucent on purpose (the last two digits are alpha): Monaco paints decorations
 * over the selection, and an opaque tint hid it on every changed line. The tints are faint enough
 * that text keeps the editor's own contrast. The overview ruler's marks and the bar beside each
 * changed line (`*Bar`, the colours themselves) stay solid.
 */
export const DIFF_COLOURS = {
    light: {
        changedBackground: '#3a6df022', changedTextBackground: '#3a6df05c',
        insertedBackground: '#1a7f3733', insertedTextBackground: '#1a7f3755', insertedMarkColor: '#7fc493',
        removedBackground: '#cf222e2b', removedTextBackground: '#cf222e4d', removedMarkColor: '#e8999e',
        changedBar: '#3a6df0', insertedBar: '#1a7f37', removedBar: '#cf222e',
    },
    dark: {
        changedBackground: '#5b8cff24', changedTextBackground: '#5b8cff6b',
        insertedBackground: '#3fb95033', insertedTextBackground: '#3fb95059', insertedMarkColor: '#2f7a3f',
        removedBackground: '#f8514930', removedTextBackground: '#f8514959', removedMarkColor: '#9a3a37',
        changedBar: '#5b8cff', insertedBar: '#3fb950', removedBar: '#f85149',
    },
};

/**
 * The diff colours the compare window's own stylesheet reads, as `--p-diff-*`: the changed lines'
 * blue and the bars. The added and removed tints reach Monaco through its theme (`monaco-theme.ts`).
 */
function diffTokens(scheme: (typeof DIFF_COLOURS)['light']) {
    const { changedBackground, changedTextBackground, changedBar, insertedBar, removedBar } = scheme;
    return { changedBackground, changedTextBackground, changedBar, insertedBar, removedBar };
}

/*
 * The app's own scheme-dependent colours. Every key in LIGHT has its twin in DARK (DARK's type
 * is LIGHT's, so a missing twin is a build error), except the fill, whose dark twin only
 * `darkFillPreset` writes. Groups:
 * - neutrals: headings, the quiet wells and stripes behind code, chips and table heads;
 * - accent: the primary hue's tints, for selected and highlighted things;
 * - fill: a control filled with the primary colour, as a primary button is (PrimeNG's own filled
 *   controls take the dark one through `darkFillPreset`, which a provider's colour repaints);
 * - one group per tone (danger, warn = orange, caution = yellow, success, info), each with a
 *   tinted `background`, a `softBackground` for chips, borders, a `solid` / `markColor` for icons
 *   and chart marks, and its text colours (`color` on a card, `noticeColor` on its own tint);
 * - status: the contrast-checked toast, tag and danger-button pairs, read through the
 *   `--sv-*` names in styles.scss (their solids, the same in both schemes, are in EITHER_SCHEME);
 * - a few one-off roles (a link, the inverse snackbar, the PDF frame's colours, the drop target).
 */
const LIGHT = {
    heading: { color: '{surface.900}' },
    // Behind a storage provider's logo (BrandingService). There is one logo for both schemes and
    // most are drawn for white, so the dark scheme sets it on a white plate.
    brandLogo: { background: 'transparent' },
    subtle: {
        background: '{surface.100}',
        strongBackground: '{surface.200}',
        strongerBackground: '{surface.300}',
    },
    faint: {
        background: '{surface.50}',
        borderColor: '{surface.100}',
        color: '{surface.400}',
    },
    strong: { borderColor: '{surface.300}' },
    diff: diffTokens(DIFF_COLOURS.light),
    accent: {
        borderColor: '{primary.200}',
        hoverBorderColor: '{primary.300}',
        markColor: '{primary.200}',
        solid: '{primary.500}',
        color: '{primary.700}',            // 7.6:1 on white
        strongColor: '{primary.800}',
        deepColor: '{primary.900}',
    },
    fill: {
        background: '{primary.color}',
        hoverBackground: '{primary.hover.color}',
        color: ON_FILL,
    },
    danger: {
        background: '#fff5f5',
        softBackground: '#ffd0ce',
        borderColor: '#ffaca7',
        markColor: '#ff6259',
        solid: '#ff3d32',
        color: '#d9342b',
        strongColor: '#b32b23',            // 5.9:1 on white
        deepColor: '#8c221c',
        noticeColor: '#661814',
    },
    warn: {
        background: '#fff8f3',
        softBackground: '#feddc7',
        borderColor: '#fcc39b',
        markColor: '#fba86f',
        solid: '#f97316',
        color: '#d46213',
        strongColor: '#893f0c',
        noticeColor: '#642e09',
    },
    caution: {
        background: '#fefbf3',
        softBackground: '#faedc4',
        borderColor: '#f6de95',
        strongBorderColor: '#f2d066',
        markColor: '#eec137',
        solid: '#eab308',
        color: '#c79807',
        strongColor: '#816204',
        noticeColor: '#5e4803',
    },
    success: {
        background: '#f4fcf7',
        softBackground: '#caf1d8',
        borderColor: '#a0e6ba',
        solid: '#22c55e',
        color: '#1da750',
        strongColor: '#188a42',
        deepColor: '#136c34',
        labelColor: '#2a6f2a',
        noticeColor: '#0e4f26',
    },
    info: {
        background: '#f5f9ff',
        softBackground: '#d0e1fd',
        borderColor: '#abc9fb',
        solid: '#3b82f6',
        color: '#295bac',
        strongColor: '#204887',
        noticeColor: '#183462',
    },
    agent: { background: '#ead6fd', color: '#432263' },
    status: {
        success: { color: '#0b6b4a', iconColor: '#15803d' },  // 5.9:1 on the toast's #e4f8f0; 5.0:1 on white
        info: { color: '#3730a3' },            // 8.3:1 on #e9e9ff
        warning: { color: '#8a4b00' },         // 6.2:1 on #fff2e2
        danger: { color: '#a61b1b', background: '#ffe7e6', itemColor: '#b91c1c' },  // 6.4:1; the menu's Delete 6.5:1
    },
    note: {
        info: { background: '#e9e9ff' },
        warn: { background: '#fff2e2' },
    },
    link: { color: '#0066cc' },
    // The PDF frame's own colours (src/pdf-viewer/viewer.css), for the app's button drawn over it.
    pdfFrame: { ground: '#e2e8f0', lineColor: '#cbd5e1', controlBackground: '#ffffff', color: '#334155' },
    dropTarget: { background: '#d3d3d3' },     // lightgray
    formError: { color: '#e24c4c' },
    columnDivider: { color: '#000000' },
    mark: { background: '#fff8e1', color: '#000000' },   // the browser's own mark text
    quote: { borderColor: '#90a4ae' },
    inverse: {
        background: '#212121',
        color: '#fafafa',
        mutedColor: '#e0e0e0',
        accentColor: '{primary.200}',
        markColor: '{primary.300}',
    },
};

const DARK: Omit<typeof LIGHT, 'fill'> = {
    heading: { color: '{surface.0}' },
    brandLogo: { background: '{surface.0}' },
    subtle: {
        background: '{surface.800}',
        strongBackground: '{surface.700}',
        strongerBackground: '{surface.600}',
    },
    faint: {
        background: '#1b1f29',
        borderColor: '{surface.800}',
        color: '{surface.500}',
    },
    strong: { borderColor: '{surface.600}' },
    diff: diffTokens(DIFF_COLOURS.dark),
    accent: {
        borderColor: '{primary.800}',
        hoverBorderColor: '{primary.600}',
        markColor: '{primary.600}',
        solid: '{primary.400}',
        color: '{primary.300}',            // 8.7:1 on the card
        strongColor: '{primary.200}',
        deepColor: '{primary.100}',
    },
    danger: {
        background: '#3a1f22',
        softBackground: '#4c1d1d',
        borderColor: '#7f2d2d',
        markColor: '#f87171',
        solid: '#f87171',
        color: '#f87171',                  // 6.3:1 on the card
        strongColor: '#fca5a5',            // 7.9:1 on its background
        deepColor: '#fca5a5',              // 7.4:1 on its soft background
        noticeColor: '#fecaca',            // 10.4:1 on its background
    },
    warn: {
        background: '#3a2618',
        softBackground: '#4a2a14',
        borderColor: '#7c3f17',
        markColor: '#fb923c',
        solid: '#fb923c',
        color: '#fdba74',                  // 10.3:1 on the card
        strongColor: '#fed7aa',            // 9.5:1 on its soft background
        noticeColor: '#fdba74',            // 8.5:1 on its background
    },
    caution: {
        background: '#3a3118',
        softBackground: '#4a3d12',
        borderColor: '#6b5310',
        strongBorderColor: '#8a6d12',
        markColor: '#facc15',
        solid: '#facc15',
        color: '#fde047',
        strongColor: '#fde047',            // 9.8:1 on its background
        noticeColor: '#fef08a',            // 11.1:1 on its background, 9.2:1 on its soft one
    },
    success: {
        background: '#1a3426',
        softBackground: '#1f4a30',
        borderColor: '#2f6b45',
        solid: '#4ade80',
        color: '#4ade80',                  // 10.0:1 on the card
        strongColor: '#86efac',
        deepColor: '#86efac',              // 9.6:1 on its background, 7.2:1 on its soft one
        labelColor: '#86efac',
        noticeColor: '#bbf7d0',            // 11.1:1 on its background
    },
    info: {
        background: '#1e293e',
        softBackground: '#1e3a66',
        borderColor: '#2c4f86',
        solid: '#60a5fa',
        color: '#93c5fd',                  // 9.7:1 on the card
        strongColor: '#bfdbfe',            // 8.0:1 on its soft background
        noticeColor: '#bfdbfe',            // 10.3:1 on its background
    },
    agent: { background: '#3b2556', color: '#e9d5ff' },  // 9.7:1
    status: {
        success: { color: '#86efac', iconColor: '#4ade80' },  // 9.6:1 on the dark toast's tint; 10.0:1 on the card
        info: { color: '#c7d2fe' },            // 9.1:1 on the info tint
        warning: { color: '#fdba74' },         // 8.5:1
        danger: { color: '#fca5a5', background: '#3a1f22', itemColor: '#fca5a5' },  // 7.9:1; the menu's Delete 7.9:1 focused
    },
    note: {
        info: { background: '#25254a' },                      // 9.8:1 under status.info.color
        warn: { background: '#3a2618' },
    },
    link: { color: '#93c5fd' },                           // 9.7:1
    pdfFrame: { ground: '{surface.950}', lineColor: '{surface.600}', controlBackground: '{surface.800}', color: '{surface.100}' },
    dropTarget: { background: '{surface.700}' },
    formError: { color: '#f87171' },                       // 6.3:1
    columnDivider: { color: '{surface.500}' },
    mark: { background: '#3a3118', color: '{surface.50}' },  // 12.3:1
    quote: { borderColor: '{surface.600}' },
    inverse: {
        background: '{surface.100}',
        color: '{surface.900}',            // 16.1:1
        mutedColor: '{surface.600}',
        accentColor: '{primary.700}',      // 7.2:1
        markColor: '{primary.500}',
    },
};

/**
 * The app's own colours that stay the same in both schemes, beside LIGHT and DARK under
 * `extend`, read as `--p-<path>` like them.
 */
const EITHER_SCHEME = {
    status: {
        // White text on each solid, 5:1 or more, which reads on a dark page as on a light one.
        success: { solid: '#15803d' },         // 5.0:1 under white
        info: { solid: '#1d4ed8' },            // 6.7:1
        warning: { solid: '#c2410c' },         // 5.2:1 — orange, not red: a warning, not an error
        danger: { solid: '#b91c1c', hover: '#991b1b' },  // 6.5:1
        onSolidColor: '#ffffff',
    },
    // The welcome page's logo tile: deep indigo under white text.
    hero: { startColor: '{primary.600}', endColor: '{primary.700}', color: '#ffffff' },  // 6.3:1 at its lightest
};

/**
 * The app's own primary palette, indigo. A provider's dedicated install replaces it with its own
 * colour at runtime and puts this back when it goes (`BrandingService`).
 */
/** The dark scheme's primary colour as hex (indigo 400), for what draws outside the preset: Monaco. */
export const STREAM_VESSEL_DARK_PRIMARY = '#818cf8';

export const STREAM_VESSEL_PRIMARY = {
    50: '{indigo.50}',
    100: '{indigo.100}',
    200: '{indigo.200}',
    300: '{indigo.300}',
    400: '{indigo.400}',
    500: '{indigo.500}',
    600: '{indigo.600}',
    700: '{indigo.700}',
    800: '{indigo.800}',
    900: '{indigo.900}',
    950: '{indigo.950}',
};

/**
 * Lara with the indigo the app has always used. The primary shades are contrast-checked (indigo
 * 600, 700 and 800, each AA under white text), not Lara's own 500, and so is the muted text. The
 * app's own stylesheets read these through the old theme's names (`_legacy-theme-tokens.scss`).
 */
export const StreamVesselPreset = definePreset(Lara, {
    semantic: {
        primary: STREAM_VESSEL_PRIMARY,
        colorScheme: {
            light: {
                primary: {
                    color: '{primary.600}',        // 6.3:1 under white text, 5.6:1 as text on the page's grey
                    contrastColor: ON_FILL,
                    hoverColor: '{primary.700}',   // 7.9:1 under white
                    activeColor: '{primary.800}',  // 10.4:1
                },
                text: {
                    // Lara's slate 500 is 4.3:1 on the page's grey (#eff3f8), short of WCAG AA's
                    // 4.5:1 for small text; this is 4.9:1 there and 5.4:1 on white.
                    mutedColor: '#5f6b76',
                },
            },
            // Lara's dark scheme is neutral zinc, nearly black, under pure white text. These
            // greys lean to the indigo the way the light scheme's slate does, the page sits a
            // step below the cards, and text is a soft white. Contrast is measured on the card
            // (surface 900).
            dark: {
                surface: DARK_SURFACE,
                // Lara's primary (400) stays: as text, icons and marks it is 5.8:1 on the card. A
                // filled control takes the dark fill instead, under white text, as in the light scheme.
                primary: { contrastColor: '{surface.950}' },
                text: { color: '{surface.100}' },
                highlight: {
                    background: 'color-mix(in srgb, {primary.400}, transparent 80%)',
                    focusBackground: 'color-mix(in srgb, {primary.400}, transparent 70%)',
                    color: '{primary.100}',            // 11:1 on the selected row
                    focusColor: '{primary.50}',
                },
                formField: {
                    // Lara puts fields on the page's own black, a hole in a dialog; here they
                    // sit on the card and show by their border.
                    background: '{surface.900}',
                    disabledBackground: '{surface.800}',
                    filledFocusBackground: '{surface.900}',
                    color: '{text.color}',
                },
            },
        },
    },
    // The app's own colours that change with the scheme, beside PrimeNG's, each named for its role
    // and read as `--p-<path>` (`page.background` is `--p-page-background`). Light values are the
    // colours the app drew before it had a dark scheme; dark ones are measured against the dark
    // card (surface 900, #161a23) or, for text on a tint, against that tint.
    extend: {
        ...EITHER_SCHEME,
        colorScheme: {
            light: {
                page: { background: LIGHT_PAGE_BACKGROUND },
                ...LIGHT,
            },
            dark: {
                page: { background: '{surface.950}' },
                ...DARK,
            },
        },
    },
    components: {
        // PrimeNG 17's Lara filled the chosen segment with the primary colour; 21's tints it
        // with the highlight colour, which reads as hovered rather than chosen.
        togglebutton: {
            root: {
                checkedBackground: '{primary.color}',
                checkedColor: '{primary.contrast.color}',
                checkedBorderColor: '{primary.color}',
            },
            icon: {
                checkedColor: '{primary.contrast.color}',
            },
        },
    },
}, darkFillPreset(STREAM_VESSEL_DARK_FILL));

/**
 * Every control the dark fill colours, as a preset fragment: the preset applies the app's own, and
 * a provider's dedicated install repaints them with its colour (`PRIMARY_PAINTER`).
 */
export function darkFillPreset(fill: DarkFill) {
    const { background, hoverBackground, activeBackground } = fill;
    const checked = {
        root: {
            checkedBackground: background,
            checkedBorderColor: background,
            checkedFocusBorderColor: background,
            checkedHoverBackground: hoverBackground,
            checkedHoverBorderColor: hoverBackground,
        },
        icon: { checkedColor: ON_FILL, checkedHoverColor: ON_FILL },
    };
    return {
        extend: { colorScheme: { dark: { fill: { background, hoverBackground, color: ON_FILL } } } },
        components: {
            button: {
                colorScheme: {
                    dark: {
                        root: {
                            primary: {
                                background,
                                hoverBackground,
                                activeBackground,
                                borderColor: background,
                                hoverBorderColor: hoverBackground,
                                activeBorderColor: activeBackground,
                                color: ON_FILL,
                                hoverColor: ON_FILL,
                                activeColor: ON_FILL,
                            },
                        },
                    },
                },
            },
            // A checked box, radio or switch takes the fill too, as it does in the light scheme:
            // against the card the app's own is 3.6:1, past the 3:1 a control's boundary needs.
            checkbox: { colorScheme: { dark: checked } },
            radiobutton: { colorScheme: { dark: checked } },
            toggleswitch: {
                colorScheme: {
                    dark: {
                        root: { checkedBackground: background, checkedHoverBackground: hoverBackground },
                        handle: {
                            checkedBackground: ON_FILL,
                            checkedHoverBackground: ON_FILL,
                            checkedColor: background,
                            checkedHoverColor: hoverBackground,
                        },
                    },
                },
            },
            togglebutton: {
                colorScheme: {
                    dark: {
                        root: { checkedBackground: background, checkedColor: ON_FILL, checkedBorderColor: background },
                        icon: { checkedColor: ON_FILL },
                    },
                },
            },
        },
    };
}

export const primeNgConfig: PrimeNGConfigType = {
    ripple: true,
    theme: {
        preset: StreamVesselPreset,
        options: {
            // The class ColorSchemeService puts on <html> for the dark scheme, from the user's
            // Light / Dark / System setting. Not PrimeNG's default, 'system': that would follow
            // the OS whatever the user chose.
            darkModeSelector: '.sv-dark-mode',
            // PrimeNG's runtime styles go in a layer, so the app's own (unlayered) overrides win
            // over them whatever order the style elements land in. The order names sv-base too
            // (styles.scss): these styles reach the page before styles.css, and the first
            // statement of the order is the one that counts.
            cssLayer: { name: 'primeng', order: 'sv-base, primeng' },
        },
    },
};
