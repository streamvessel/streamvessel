import { MonacoGlobal, monacoGlobal } from '../utils/monaco-global';
import { DARK_SURFACE, DIFF_COLOURS, STREAM_VESSEL_DARK_PRIMARY } from './primeng-theme';

/**
 * Monaco's dark theme, on the app's dark greys. Monaco's own `vs-dark` paints a neutral #1e1e1e,
 * a warm grey that sits apart from the indigo-tinted cards around every editor.
 */
export const MONACO_DARK_THEME = 'sv-dark';

/** Monaco's light theme: its own `vs`, with the compare window's diff colours. */
export const MONACO_LIGHT_THEME = 'sv-light';

/**
 * The diff colours (DIFF_COLOURS) as Monaco's theme keys. Monaco paints both sides of a changed
 * hunk as removed and inserted; the compare window repaints those lines blue with decorations of
 * its own, so these are the added (green) and removed (red) lines. No diagonal fill: the filler
 * rows that line the sides up stay plain, as IntelliJ draws them.
 */
function diffColours(scheme: (typeof DIFF_COLOURS)['light']): Record<string, string> {
    return {
        'diffEditor.insertedLineBackground': scheme.insertedBackground,
        'diffEditor.insertedTextBackground': scheme.insertedTextBackground,
        'diffEditor.removedLineBackground': scheme.removedBackground,
        'diffEditor.removedTextBackground': scheme.removedTextBackground,
        'diffEditorGutter.insertedLineBackground': scheme.insertedBackground,
        'diffEditorGutter.removedLineBackground': scheme.removedBackground,
        'diffEditorOverview.insertedForeground': scheme.insertedMarkColor,
        'diffEditorOverview.removedForeground': scheme.removedMarkColor,
        'diffEditor.diagonalFill': '#00000000',
        'diffEditor.border': '#00000000',
    };
}

/** The selection is the dark scheme's primary, at 35% and 20%: indigo, or a provider's colour. */
let selection = STREAM_VESSEL_DARK_PRIMARY;

/**
 * Sets the selection's colour from the dark scheme's primary (BrandingService's painter). Monaco
 * may load before or after: a loaded one is redefined, which redraws the editors on that theme,
 * and one still to load takes the colour when `defineMonacoThemes` runs.
 */
export function setMonacoSelectionColour(hex: string, monaco: MonacoGlobal | undefined = monacoGlobal()): void {
    if (hex === selection) return;
    selection = hex;
    defineMonacoThemes(monaco);
}

/** Defines the themes on the loaded Monaco. The editor wrapper runs it once Monaco has loaded, before the first editor. */
export function defineMonacoThemes(monaco: MonacoGlobal | undefined = monacoGlobal()): void {
    monaco?.editor.defineTheme(MONACO_LIGHT_THEME, {
        base: 'vs',
        inherit: true,
        rules: [],
        colors: diffColours(DIFF_COLOURS.light),
    });
    monaco?.editor.defineTheme(MONACO_DARK_THEME, {
        base: 'vs-dark',
        inherit: true,
        rules: [],
        colors: {
            'editor.background': DARK_SURFACE[900],
            'editor.foreground': DARK_SURFACE[100],
            'editorGutter.background': DARK_SURFACE[900],
            'editorLineNumber.foreground': DARK_SURFACE[400],         // 5.7:1, as muted text
            'editorLineNumber.activeForeground': DARK_SURFACE[100],
            'editor.lineHighlightBackground': DARK_SURFACE[800],
            'editor.lineHighlightBorder': '#00000000',
            'editor.selectionBackground': `${selection}59`,
            'editor.inactiveSelectionBackground': `${selection}33`,
            'editorCursor.foreground': DARK_SURFACE[100],
            'editorIndentGuide.background1': DARK_SURFACE[700],
            'editorWidget.background': DARK_SURFACE[800],
            'editorWidget.border': DARK_SURFACE[600],
            'editorSuggestWidget.background': DARK_SURFACE[800],
            'editorSuggestWidget.border': DARK_SURFACE[600],
            'editorSuggestWidget.selectedBackground': DARK_SURFACE[700],
            'editorHoverWidget.background': DARK_SURFACE[800],
            'editorHoverWidget.border': DARK_SURFACE[600],
            'input.background': DARK_SURFACE[900],
            'input.border': DARK_SURFACE[600],
            'scrollbarSlider.background': `${DARK_SURFACE[600]}80`,
            'scrollbarSlider.hoverBackground': `${DARK_SURFACE[500]}b3`,
            'scrollbarSlider.activeBackground': DARK_SURFACE[500],
            ...diffColours(DIFF_COLOURS.dark),
        },
    });
}
