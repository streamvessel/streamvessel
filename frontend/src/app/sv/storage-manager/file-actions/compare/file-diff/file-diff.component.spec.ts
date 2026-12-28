import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Subject, of, throwError } from 'rxjs';
import type { MockedObject } from 'vitest';
import type { editor } from 'monaco-editor';
import { Connector } from '../../../connectors/connector';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { fakeConnector } from '../../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../../connectors/testing/fake-registry';
import { ExplorerItem } from '../../../common/explorer-item';
import { StoredFile } from '../../../service/dto/stored-file';
import { ColorSchemeService } from '../../../../../service/color-scheme.service';
import { compareSide } from '../compare-side';
import { FileDiffComponent, FileDiffData, changeAt, changeLine, positionText, wholeLinesOnOneSide } from './file-diff.component';

const change = (originalStart: number, originalEnd: number, modifiedStart: number, modifiedEnd: number): editor.ILineChange => ({
    originalStartLineNumber: originalStart, originalEndLineNumber: originalEnd,
    modifiedStartLineNumber: modifiedStart, modifiedEndLineNumber: modifiedEnd, charChanges: undefined,
});

describe('FileDiffComponent helpers', () => {
    it('says where it is among the differences', () => {
        expect(positionText(0, -1)).toBe('No differences');
        expect(positionText(0, -1, 'encoding')).toBe('Text identical, encoding differs');
        expect(positionText(0, -1, 'line-endings')).toBe('Text identical, line endings differ');
        expect(positionText(1, -1)).toBe('1 difference');
        expect(positionText(4, -1)).toBe('4 differences');
        expect(positionText(4, 1)).toBe('Difference 2 of 4');
    });

    it('places a deletion after the line Monaco names on the right', () => {
        expect(changeLine(change(3, 4, 2, 0))).toBe(3);
        expect(changeLine(change(3, 4, 3, 5))).toBe(3);
    });

    it('finds the difference a line on the right falls in', () => {
        const changes = [change(2, 2, 2, 2), change(5, 6, 4, 0), change(0, 0, 8, 10)];
        expect(changeAt(changes, 2)).toBe(0);
        expect(changeAt(changes, 5)).toBe(1);
        expect(changeAt(changes, 9)).toBe(2);
        expect(changeAt(changes, 7)).toBe(-1);
    });
});

describe('FileDiffComponent', () => {
    const SD = { connectionId: 'c', rootId: 'b' };
    const file = (name: string, size = 3): ExplorerItem => ({
        id: name, parentId: '', name, displayPath: name, isFolder: false, extension: name.split('.').pop()!, size,
    });
    const bytes = (text: string): StoredFile => ({ bytes: new TextEncoder().encode(text) });

    let connector: MockedObject<Connector>;
    let fixture: ComponentFixture<FileDiffComponent>;
    let component: FileDiffComponent;
    let close: ReturnType<typeof vi.fn>;
    let dialog: HTMLElement;

    function create(left = file('a.txt'), right = file('b.txt')): void {
        close = vi.fn();
        TestBed.configureTestingModule({
            declarations: [FileDiffComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: DynamicDialogConfig, useValue: { data: { pair: { left: compareSide(SD, left), right: compareSide(SD, right) } } satisfies FileDiffData } },
                { provide: DynamicDialogRef, useValue: { close } },
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: ColorSchemeService, useValue: { dark: false, applyToMonaco: () => undefined } },
            ],
        });
        fixture = TestBed.createComponent(FileDiffComponent);
        component = fixture.componentInstance;
        // The window PrimeNG would draw it in, so it can be the topmost dialog.
        dialog = document.createElement('div');
        dialog.className = 'p-dialog';
        dialog.appendChild(fixture.nativeElement);
        document.body.appendChild(dialog);
        fixture.detectChanges();
    }

    beforeEach(() => {
        connector = fakeConnector();
    });

    afterEach(() => {
        fixture?.destroy();
        dialog?.remove();
    });

    it('does not swap while the sides are being read, so each keeps its name', () => {
        const reads = { a: new Subject<StoredFile>(), b: new Subject<StoredFile>() };
        connector.readFile.mockImplementation((_scope, id) => reads[id === 'a.txt' ? 'a' : 'b']);
        create();

        component.swap();
        reads.a.next(bytes('one\n'));
        reads.a.complete();
        reads.b.next(bytes('two\n'));
        reads.b.complete();

        expect(component.pair.left.item.id).toBe('a.txt');
        expect(component.view).toEqual(expect.objectContaining({ kind: 'diff', left: 'one\n', right: 'two\n' }));
        component.swap();
        expect(component.pair.left.item.id).toBe('b.txt');
        expect(component.view).toEqual(expect.objectContaining({ left: 'two\n', right: 'one\n' }));
    });

    it('reads again only the side that failed', () => {
        let leftReads = 0;
        connector.readFile.mockImplementation((_scope, id) => {
            if (id === 'a.txt') {
                leftReads++;
                return leftReads === 1 ? throwError(() => ({ status: 500 })) : of(bytes('one\n'));
            }
            return of(bytes('two\n'));
        });
        create();
        expect(component.view?.kind).toBe('card');

        component.retry();

        expect(connector.readFile.mock.calls.map(call => call[1])).toEqual(['a.txt', 'b.txt', 'a.txt']);
        expect(component.view?.kind).toBe('diff');
    });

    it('closes on Esc wherever the focus is, but only as the topmost window', () => {
        connector.readFile.mockReturnValue(of(bytes('x')));
        create();

        const above = document.createElement('div');
        above.className = 'p-dialog';
        document.body.appendChild(above);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(close).not.toHaveBeenCalled();

        above.remove();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(close).toHaveBeenCalledTimes(1);
    });

    it('leaves an Esc Monaco took (its find box) alone', () => {
        connector.readFile.mockReturnValue(of(bytes('x')));
        create();
        const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        event.preventDefault();
        document.dispatchEvent(event);
        expect(close).not.toHaveBeenCalled();
    });

    /**
     * Monaco as the wrapper loads it, with only what the window calls: `createModel` records the
     * language each model is made in, and the registry lists `registered`.
     */
    function loadMonaco(registered: { id: string; extensions?: string[] }[] = []): { languages: string[] } {
        const made = { languages: [] as string[] };
        (globalThis as { monaco?: unknown }).monaco = {
            editor: {
                createModel: (_text: string, language: string) => {
                    made.languages.push(language);
                    return { dispose: () => undefined };
                },
                setModelLanguage: () => undefined,
            },
            languages: { getLanguages: () => registered },
        };
        return made;
    }

    /** The diff editor the wrapper hands the window once Monaco is loaded. */
    function diffEditorStub(): editor.IStandaloneDiffEditor {
        const side = {
            onDidChangeCursorPosition: () => ({ dispose: () => undefined }),
            createDecorationsCollection: () => ({ set: () => undefined, clear: () => undefined }),
        };
        return {
            onDidUpdateDiff: () => ({ dispose: () => undefined }),
            getOriginalEditor: () => side,
            getModifiedEditor: () => side,
            setModel: () => undefined,
        } as unknown as editor.IStandaloneDiffEditor;
    }

    afterEach(() => {
        delete (globalThis as { monaco?: unknown }).monaco;
    });

    it('shows a lone .gz in the language of the file inside it', async () => {
        connector.viewAs!.mockImplementation((item: ExplorerItem) =>
            item.name.endsWith('.gz') ? { id: `${item.id}!/config.json`, extension: 'json' } : undefined);
        connector.readHead!.mockReturnValue(of(new Blob(['{"a": 2}\n'])));
        connector.readFile.mockReturnValue(of(bytes('{"a": 1}\n')));
        create(file('config.json'), file('config.json.gz'));

        await vi.waitFor(() => expect(component.view?.kind).toBe('diff'));
        const made = loadMonaco();
        component.onDiffEditorInit(diffEditorStub());
        expect(made.languages).toEqual(['json', 'json']);
    });

    it('asks Monaco for a language only its registry knows once Monaco has loaded', () => {
        connector.readFile.mockReturnValue(of(bytes('syntax = "proto3";\n')));
        // The compare window is the first Monaco window of the session: nothing has loaded it yet.
        create(file('a.proto'), file('b.proto'));
        expect(component.view?.kind).toBe('diff');

        const made = loadMonaco([{ id: 'proto', extensions: ['.proto'] }]);
        component.onDiffEditorInit(diffEditorStub());

        expect(made.languages).toEqual(['proto', 'proto']);
    });

    it('says why a side not refused by the browser is not in the diff', () => {
        connector.readFile.mockImplementation((_scope, id) => id === 'a.txt'
            ? throwError(() => ({ status: 404 })) : of(bytes('two\n')));
        create();
        expect(component.noteOf(component.left)).toBe('This file no longer exists');
    });
});

describe('wholeLinesOnOneSide', () => {
    const inner = (o: [number, number, number, number], m: [number, number, number, number]): editor.ICharChange => ({
        originalStartLineNumber: o[0], originalStartColumn: o[1], originalEndLineNumber: o[2], originalEndColumn: o[3],
        modifiedStartLineNumber: m[0], modifiedStartColumn: m[1], modifiedEndLineNumber: m[2], modifiedEndColumn: m[3],
    });
    const hunk = (charChanges: editor.ICharChange[]): editor.ILineChange => ({
        originalStartLineNumber: 3, originalEndLineNumber: 6, modifiedStartLineNumber: 5, modifiedEndLineNumber: 5, charChanges,
    });
    // Lines 3–5 removed whole ("// a", "// b", ""), and line 6's "5" changed to "10".
    const originalWidths: Record<number, number> = { 3: 5, 4: 5, 5: 1, 6: 21 };
    const changes = hunk([inner([3, 1, 6, 1], [5, 1, 5, 1]), inner([6, 15, 6, 16], [5, 15, 5, 17])]);

    it('names the lines removed whole, an empty one among them, and leaves the edited line', () => {
        expect([...wholeLinesOnOneSide(changes, 'original', line => originalWidths[line])]).toEqual([3, 4, 5]);
    });

    it('names nothing on the side whose inner changes all have a range opposite', () => {
        expect([...wholeLinesOnOneSide(changes, 'modified', () => 22)]).toEqual([]);
    });

    it('names a line added whole at the end of a hunk, ending past its last column', () => {
        const added = hunk([inner([6, 22, 6, 22], [6, 22, 7, 20])]);
        expect([...wholeLinesOnOneSide(added, 'modified', () => 20)]).toEqual([7]);
    });

    it('names nothing for a hunk Monaco gave no inner changes', () => {
        expect([...wholeLinesOnOneSide(hunk(undefined), 'original', () => 5)]).toEqual([]);
    });
});
