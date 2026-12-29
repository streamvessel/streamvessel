import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { windowsNameProblem, windowsPathProblem } from './windows-names';

describe('windowsNameProblem', () => {
    it('refuses device names, with or without an extension, in any case', () => {
        for (const name of ['CON', 'con', 'Prn.txt', 'AUX', 'nul.tar.gz', 'COM1', 'com9', 'LPT1', 'lpt¹', 'CONIN$', 'conout$.log']) {
            assert.match(windowsNameProblem(name) ?? '', /device/, name);
        }
    });

    it('allows names that only start like a device', () => {
        for (const name of ['console.txt', 'nully', 'com10', 'lpt', 'auxiliary', 'con_', 'a.con']) {
            assert.equal(windowsNameProblem(name), undefined, name);
        }
    });

    it('refuses a trailing dot or space, forbidden characters and control characters', () => {
        assert.match(windowsNameProblem('report.') ?? '', /dot/);
        assert.match(windowsNameProblem('report ') ?? '', /space/);
        for (const ch of ['<', '>', ':', '"', '|', '?', '*', '\\', '/']) {
            assert.match(windowsNameProblem(`a${ch}b`) ?? '', /does not allow/, ch);
        }
        assert.match(windowsNameProblem('a\u0001b') ?? '', /control/);
        assert.match(windowsNameProblem('') ?? '', /empty/);
        assert.match(windowsNameProblem('..') ?? '', /empty/);
        assert.match(windowsNameProblem('x'.repeat(256)) ?? '', /255/);
        assert.equal(windowsNameProblem('x'.repeat(255)), undefined);
    });

    it('allows ordinary names, a leading dot and Unicode', () => {
        for (const name of ['.gitignore', 'Отчёт 2026.docx', 'a b.c', '日本語.txt', 'x.y.z']) {
            assert.equal(windowsNameProblem(name), undefined, name);
        }
    });
});

describe('windowsPathProblem', () => {
    it('checks every segment of an id, a folder\'s trailing slash aside', () => {
        assert.equal(windowsPathProblem('Docs/Sub/a.txt'), undefined);
        assert.equal(windowsPathProblem('Docs/Sub/'), undefined);
        assert.match(windowsPathProblem('Docs/aux/a.txt') ?? '', /device/);
        assert.match(windowsPathProblem('Docs./a.txt') ?? '', /dot/);
    });
});
