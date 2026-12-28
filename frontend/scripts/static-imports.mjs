import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const read = new Map();

/** The app's own files a source loads with it: static imports and re-exports that are left once its types are gone. */
export function staticImports(file) {
    if (!read.has(file)) read.set(file, readStaticImports(file));
    return read.get(file);
}

function readStaticImports(file) {
    // The metadata keeps the services a constructor names, as Angular's compiler does.
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
        fileName: file,
        compilerOptions: {
            target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022,
            experimentalDecorators: true, emitDecoratorMetadata: true,
        },
    });
    return ts.createSourceFile(file, outputText, ts.ScriptTarget.ES2022, false, ts.ScriptKind.JS).statements
        .map(statement => statement.moduleSpecifier?.text)
        .filter(name => name?.startsWith('.'))
        .map(name => path.resolve(path.dirname(file), name))
        .map(name => [`${name}.ts`, path.join(name, 'index.ts')].find(existsSync))
        .filter(Boolean);
}
