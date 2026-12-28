/** The `monaco` global, there once the editor wrapper has loaded it. A type only: nothing is imported. */
export type MonacoGlobal = typeof import('monaco-editor');

/** The loaded Monaco, or undefined before any editor has opened. */
export function monacoGlobal(): MonacoGlobal | undefined {
    return (globalThis as { monaco?: MonacoGlobal }).monaco;
}
