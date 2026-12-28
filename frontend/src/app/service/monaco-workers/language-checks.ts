import { MonacoGlobal, monacoGlobal } from '../../utils/monaco-global';

/** The TypeScript and JavaScript defaults, wherever this Monaco keeps them. */
type TypeScriptApi = MonacoGlobal['typescript'];

/**
 * Turns off Monaco's checking of TypeScript, JavaScript, CSS, SCSS, Less and HTML, keeping the
 * colouring. Monaco checks every model in those languages by default. An editor or compare window
 * here shows one file with no project around it, so the TypeScript checker reported false alarms
 * ("Cannot find module './reader'"), faded "unused" code and suggestion underlines, and the CSS
 * linter's warnings (an empty rule, an unknown property) are noise in a file browser. JSON keeps
 * its check: it needs nothing outside the file, and it catches a broken config before it is saved
 * back. The options apply to every editor at once, so this runs once, as Monaco loads.
 */
export function quietLanguageChecks(monaco: MonacoGlobal | undefined = monacoGlobal()): void {
    if (!monaco) { return; }
    // 0.58 keeps them at `monaco.typescript`; `languages.typescript` is the older place.
    const ts = monaco.typescript
        ?? (monaco.languages as unknown as { typescript?: TypeScriptApi }).typescript;
    if (ts?.typescriptDefaults) {
        const off = { noSemanticValidation: true, noSyntaxValidation: true, noSuggestionDiagnostics: true };
        ts.typescriptDefaults.setDiagnosticsOptions(off);
        ts.javascriptDefaults.setDiagnosticsOptions(off);
    }
    for (const css of [monaco.css?.cssDefaults, monaco.css?.scssDefaults, monaco.css?.lessDefaults]) {
        css?.setOptions({ ...css.options, validate: false });
    }
    const html = monaco.html?.htmlDefaults;
    html?.setModeConfiguration({ ...html.modeConfiguration, diagnostics: false });
}
