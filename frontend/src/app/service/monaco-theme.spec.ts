import { MonacoGlobal } from '../utils/monaco-global';
import { MONACO_DARK_THEME, MONACO_LIGHT_THEME, defineMonacoThemes, setMonacoSelectionColour } from './monaco-theme';
import { DARK_SURFACE, DIFF_COLOURS, STREAM_VESSEL_DARK_PRIMARY } from './primeng-theme';

describe('defineMonacoThemes', () => {
    it('defines the dark theme on the card\'s grey, over vs-dark', () => {
        const defineTheme = vi.fn();
        defineMonacoThemes({ editor: { defineTheme } } as unknown as MonacoGlobal);

        expect(defineTheme).toHaveBeenCalledTimes(2);
        expect(defineTheme).toHaveBeenCalledWith(MONACO_DARK_THEME, expect.objectContaining({
            base: 'vs-dark',
            inherit: true,
            colors: expect.objectContaining({ 'editor.background': DARK_SURFACE[900] }),
        }));
    });

    it('gives both themes the compare window\'s diff colours, the light one over vs', () => {
        const defineTheme = vi.fn();
        defineMonacoThemes({ editor: { defineTheme } } as unknown as MonacoGlobal);

        expect(defineTheme).toHaveBeenCalledWith(MONACO_LIGHT_THEME, expect.objectContaining({
            base: 'vs',
            inherit: true,
            colors: expect.objectContaining({ 'diffEditor.insertedLineBackground': DIFF_COLOURS.light.insertedBackground }),
        }));
        expect(defineTheme).toHaveBeenCalledWith(MONACO_DARK_THEME, expect.objectContaining({
            colors: expect.objectContaining({ 'diffEditor.removedLineBackground': DIFF_COLOURS.dark.removedBackground }),
        }));
    });

    it('does nothing before Monaco has loaded', () => {
        expect(() => defineMonacoThemes(undefined)).not.toThrow();
    });
});

describe('setMonacoSelectionColour', () => {
    afterEach(() => setMonacoSelectionColour(STREAM_VESSEL_DARK_PRIMARY, undefined));

    it('redefines the loaded theme with a provider\'s colour as the selection', () => {
        const defineTheme = vi.fn();
        setMonacoSelectionColour('#ff8533', { editor: { defineTheme } } as unknown as MonacoGlobal);

        expect(defineTheme).toHaveBeenCalledTimes(2);
        expect(defineTheme).toHaveBeenCalledWith(MONACO_DARK_THEME, expect.objectContaining({
            colors: expect.objectContaining({
                'editor.selectionBackground': '#ff853359',
                'editor.inactiveSelectionBackground': '#ff853333',
            }),
        }));
    });

    it('keeps the colour for a Monaco that loads later', () => {
        setMonacoSelectionColour('#ff8533', undefined);
        const defineTheme = vi.fn();
        defineMonacoThemes({ editor: { defineTheme } } as unknown as MonacoGlobal);

        expect(defineTheme.mock.lastCall![1].colors['editor.selectionBackground']).toBe('#ff853359');
    });

    it('redefines nothing for the colour already set', () => {
        const defineTheme = vi.fn();
        setMonacoSelectionColour(STREAM_VESSEL_DARK_PRIMARY, { editor: { defineTheme } } as unknown as MonacoGlobal);

        expect(defineTheme).not.toHaveBeenCalled();
    });
});
