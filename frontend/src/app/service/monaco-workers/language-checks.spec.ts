import { MonacoGlobal } from '../../utils/monaco-global';
import { quietLanguageChecks } from './language-checks';

describe('quietLanguageChecks', () => {
    const OFF = { noSemanticValidation: true, noSyntaxValidation: true, noSuggestionDiagnostics: true };
    const tsDefaults = () => ({ setDiagnosticsOptions: vi.fn() });
    const cssDefaults = () => ({ options: { validate: true, lint: { emptyRules: 'warning' } }, setOptions: vi.fn() });
    const fakeMonaco = (extra: object) => ({
        css: { cssDefaults: cssDefaults(), scssDefaults: cssDefaults(), lessDefaults: cssDefaults() },
        html: { htmlDefaults: { modeConfiguration: { completionItems: true, diagnostics: true }, setModeConfiguration: vi.fn() } },
        json: { jsonDefaults: { setDiagnosticsOptions: vi.fn(), setOptions: vi.fn(), setModeConfiguration: vi.fn() } },
        languages: {},
        ...extra,
    });

    it('turns off TypeScript and JavaScript checking where Monaco 0.58 keeps them', () => {
        const api = { typescriptDefaults: tsDefaults(), javascriptDefaults: tsDefaults() };
        quietLanguageChecks(fakeMonaco({ typescript: api }) as unknown as MonacoGlobal);
        expect(api.typescriptDefaults.setDiagnosticsOptions).toHaveBeenCalledWith(OFF);
        expect(api.javascriptDefaults.setDiagnosticsOptions).toHaveBeenCalledWith(OFF);
    });

    it('finds them under languages in an older Monaco', () => {
        const api = { typescriptDefaults: tsDefaults(), javascriptDefaults: tsDefaults() };
        quietLanguageChecks(fakeMonaco({ languages: { typescript: api } }) as unknown as MonacoGlobal);
        expect(api.typescriptDefaults.setDiagnosticsOptions).toHaveBeenCalledWith(OFF);
    });

    it('turns off CSS, SCSS and Less validation, keeping their other options, and HTML diagnostics', () => {
        const monaco = fakeMonaco({});
        quietLanguageChecks(monaco as unknown as MonacoGlobal);
        for (const css of [monaco.css.cssDefaults, monaco.css.scssDefaults, monaco.css.lessDefaults]) {
            expect(css.setOptions).toHaveBeenCalledWith({ validate: false, lint: { emptyRules: 'warning' } });
        }
        expect(monaco.html.htmlDefaults.setModeConfiguration)
            .toHaveBeenCalledWith({ completionItems: true, diagnostics: false });
    });

    it('leaves JSON checking on', () => {
        const monaco = fakeMonaco({});
        quietLanguageChecks(monaco as unknown as MonacoGlobal);
        const json = monaco.json.jsonDefaults;
        expect(json.setDiagnosticsOptions).not.toHaveBeenCalled();
        expect(json.setOptions).not.toHaveBeenCalled();
        expect(json.setModeConfiguration).not.toHaveBeenCalled();
    });

    it('does nothing before Monaco has loaded', () => {
        expect(() => quietLanguageChecks(undefined)).not.toThrow();
    });
});
