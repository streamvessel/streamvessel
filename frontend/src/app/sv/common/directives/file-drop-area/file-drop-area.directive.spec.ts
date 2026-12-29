import type { MockedObject } from 'vitest';
import { Component, ElementRef, NgZone, Renderer2, ChangeDetectionStrategy } from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { DRAG_OVER_CLASS, FileDropAreaDirective } from './file-drop-area.directive';
import { ExistingFileDrop, FileHandle } from './dropped-files';
import { ExplorerItem, parentOf } from '../../../storage-manager/common/explorer-item';
import { ConnectionScope } from '../../../storage-manager/common/connection-scope';
import { EXPLORER_DRAG_TYPE } from './explorer-drag-payload';
import { hideDropBadge } from './drop-badge';
import { osFileDragEvent, passesDuring, typedDragEvent } from './testing/drag-events';
import { PlacePermission } from '../../../storage-manager/common/access-level';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { ConnectorRegistry } from '../../../storage-manager/connectors/connector-registry.service';
import { FAKE_CAPABILITIES, fakeConnector } from '../../../storage-manager/connectors/testing/fake-connector';
import { fakeRegistry } from '../../../storage-manager/connectors/testing/fake-registry';
import { ConnectorCapabilities } from '../../../storage-manager/connectors/capabilities';
import { spyObj } from '../../../../../testing/spy-obj';

function messagesStub(): MockedObject<AppMessagesService> {
    return spyObj<AppMessagesService>('AppMessagesService', ['showWarn', 'showError', 'showInfo', 'showSuccess']);
}

/** A registry whose every scope resolves to one fake connector with `capabilities`. */
function registryOf(capabilities: ConnectorCapabilities = FAKE_CAPABILITIES): ConnectorRegistry {
    const connector = fakeConnector();
    connector.capabilities.mockReturnValue(capabilities);
    return fakeRegistry(connector);
}

/** Constructed by hand, so ngOnInit never runs and the zone and renderer it uses are never read. */
function newDirective(el: ElementRef<HTMLElement> = new ElementRef(document.createElement('tr')), messages: AppMessagesService = messagesStub(), connectors: ConnectorRegistry = registryOf()): FileDropAreaDirective {
    return new FileDropAreaDirective(el, messages, 'other', new NgZone({ enableLongStackTrace: false }), {} as Renderer2, connectors);
}

function dropBadge(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[data-testid="drop-badge"]');
}

function fileItem(key: string): ExplorerItem {
    return { id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop(), isFolder: false, extension: '' };
}

function folderItem(key: string): ExplorerItem {
    const trimmed = key.endsWith('/') ? key.slice(0, -1) : key;
    return { id: key, parentId: parentOf(key), displayPath: key, name: trimmed.split('/').pop(), isFolder: true, extension: '' };
}

const SOURCE: ConnectionScope = { connectionId: 'conn-a', rootId: 'bucket-a' };
const OTHER_BUCKET: ConnectionScope = { connectionId: 'conn-a', rootId: 'bucket-b' };
const OTHER_CONNECTION: ConnectionScope = { connectionId: 'conn-b', rootId: 'bucket-b' };

function makeDirective(dropTargetPath: readonly string[]): FileDropAreaDirective {
    const directive = newDirective();
    directive.dropTargetPath = dropTargetPath;
    directive.draggedItems = [];
    directive.storageDescriptor = SOURCE;
    directive.existingFileDrop = spyObj('emitter', ['emit']) as any;
    return directive;
}

describe('FileDropAreaDirective when it does not accept drops', () => {

    function inertDirective(): {
        directive: FileDropAreaDirective;
        element: HTMLElement;
    } {
        const directive = makeDirective(['', 'a/']);
        directive.acceptsDrop = false;
        directive.uploadingFileDrop = spyObj('emitter', ['emit']) as any;
        return { directive, element: (directive as any).el.nativeElement as HTMLElement };
    }

    function dragEvent(type: string): DragEvent {
        const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
        vi.spyOn(event, 'stopPropagation').mockImplementation(() => undefined);
        vi.spyOn(event, 'preventDefault').mockImplementation(() => undefined);
        return event;
    }

    // Both matter: stopping it hides the drag from the surface, and preventing the
    // default is what would claim the drop for this element.
    it('lets a drag pass through to the surface behind it', () => {
        const { directive } = inertDirective();

        const handlers: [
            string,
            (e: DragEvent) => void
        ][] = [
            ['dragenter', e => directive.onNodeDragEnter(e)],
            ['dragover', e => directive.onNodeDragOver(e)],
            ['dragleave', e => directive.onNodeDragLeave(e)],
            ['drop', e => directive.onNodeDrop(e)],
        ];

        for (const [type, handler] of handlers) {
            const event = dragEvent(type);
            handler(event);
            expect(event.stopPropagation, type).not.toHaveBeenCalled();
            expect(event.preventDefault, type).not.toHaveBeenCalled();
        }
    });

    it('does not mark itself as the target', () => {
        const { directive, element } = inertDirective();

        directive.onNodeDragEnter(dragEvent('dragenter'));

        expect(element.className).toBe('');
    });

    it('emits nothing when a drop reaches it', () => {
        const { directive } = inertDirective();

        directive.onNodeDrop(dragEvent('drop'));

        expect((directive.existingFileDrop as any).emit).not.toHaveBeenCalled();
        expect((directive.uploadingFileDrop as any).emit).not.toHaveBeenCalled();
    });
});

describe('FileDropAreaDirective.processDroppedDataTransferData', () => {
    // A file row is not a destination — its chain ends at the
    // containing folder — so dropping a.txt onto sibling b.txt's row lands it back
    // where it already is. The old guard only compared the dragged key with the
    // row's own key, so this emitted, and S3 ran copy-onto-the-same-key then
    // delete-that-key. Move is the default drag action; no modifier required.
    it('skips emit when a file is dropped on a sibling file row', () => {
        const directive = makeDirective(['', 'a/']);

        (directive as any).processDroppedDataTransferData({ source: SOURCE, items: [fileItem('a/file.txt')] }, 'move');

        expect((directive.existingFileDrop as any).emit).not.toHaveBeenCalled();
    });

    // Not caught by the old node-id comparison: dropping a folder into something
    // beneath itself was emitted, then failed against S3.
    it('skips emit when a folder is dropped into its own descendant', () => {
        const directive = makeDirective(['', 'a/', 'a/b/', 'a/b/c/']);

        (directive as any).processDroppedDataTransferData({ source: SOURCE, items: [folderItem('a/b/')] }, 'move');

        expect((directive.existingFileDrop as any).emit).not.toHaveBeenCalled();
    });

    it('emits one ExistingFileDrop per source item when the target differs', () => {
        const directive = makeDirective(['', 'target/']);
        const sources = [fileItem('src/a.txt'), fileItem('src/b.txt')];

        (directive as any).processDroppedDataTransferData({ source: SOURCE, items: sources }, 'copy');

        const emitter = directive.existingFileDrop as any;
        expect(emitter.emit).toHaveBeenCalledTimes(2);
        const firstArg: ExistingFileDrop = vi.mocked(emitter.emit).mock.calls[0][0];
        const secondArg: ExistingFileDrop = vi.mocked(emitter.emit).mock.calls[1][0];
        expect(firstArg).toEqual({ handle: { sourceItem: sources[0], action: 'copy' }, source: SOURCE });
        expect(secondArg).toEqual({ handle: { sourceItem: sources[1], action: 'copy' }, source: SOURCE });
    });

    // Per-item refusal: one bad item in a batch must not swallow the rest. A
    // `break` here instead of `continue` passes every other test in this block,
    // because they all drop a single item.
    it('refuses only the offending item in a mixed batch', () => {
        const directive = makeDirective(['', 'a/']);
        const sources = [folderItem('a/'), fileItem('b/y.txt')];

        (directive as any).processDroppedDataTransferData({ source: SOURCE, items: sources }, 'move');

        const emitter = directive.existingFileDrop as any;
        expect(emitter.emit).toHaveBeenCalledTimes(1);
        expect(vi.mocked(emitter.emit).mock.calls[0][0])
            .toEqual({ handle: { sourceItem: sources[1], action: 'move' }, source: SOURCE });
    });

    it('carries the source storage through to the emitted drop', () => {
        const directive = makeDirective(['', 'target/']);

        (directive as any).processDroppedDataTransferData({ source: OTHER_CONNECTION, items: [fileItem('src/a.txt')] }, 'copy');

        const emitter = directive.existingFileDrop as any;
        expect(emitter.emit).toHaveBeenCalledTimes(1);
        expect(vi.mocked(emitter.emit).mock.calls[0][0].source).toEqual(OTHER_CONNECTION);
    });

    // A move deletes from the source, and the two connections can hold different
    // permissions — so the gesture lands as a copy whatever it asked for.
    it('turns a move into a copy across two connections', () => {
        const directive = makeDirective(['', 'target/']);

        (directive as any).processDroppedDataTransferData({ source: OTHER_CONNECTION, items: [fileItem('src/a.txt')] }, 'move');

        expect(vi.mocked((directive.existingFileDrop as any).emit).mock.calls[0][0].handle.action).toBe('copy');
    });

    it('keeps a move across two buckets of one connection', () => {
        const directive = makeDirective(['', 'target/']);

        (directive as any).processDroppedDataTransferData({ source: OTHER_BUCKET, items: [fileItem('src/a.txt')] }, 'move');

        expect(vi.mocked((directive.existingFileDrop as any).emit).mock.calls[0][0].handle.action).toBe('move');
    });

    // An unbound destination must not read as "same storage" for the move/copy
    // decision, even though it does for the refusal guard.
    it('downgrades to a copy when the destination storage is unknown', () => {
        const directive = makeDirective(['', 'target/']);
        directive.storageDescriptor = null;

        (directive as any).processDroppedDataTransferData({ source: OTHER_CONNECTION, items: [fileItem('src/a.txt')] }, 'move');

        expect(vi.mocked((directive.existingFileDrop as any).emit).mock.calls[0][0].handle.action).toBe('copy');
    });

    // Pairs with 'skips emit when a folder is dropped into its own descendant' above:
    // the same chain, refused within one storage and allowed across two.
    it('stands the self-nesting refusal down across two storages', () => {
        const directive = makeDirective(['', 'a/', 'a/b/', 'a/b/c/']);

        (directive as any).processDroppedDataTransferData({ source: OTHER_BUCKET, items: [folderItem('a/b/')] }, 'move');

        expect((directive.existingFileDrop as any).emit).toHaveBeenCalledTimes(1);
    });

    it('ignores a payload the parser refused', () => {
        const directive = makeDirective(['', 'target/']);

        (directive as any).processDroppedDataTransferData(null, 'move');

        expect((directive.existingFileDrop as any).emit).not.toHaveBeenCalled();
    });
});

describe('FileDropAreaDirective.onNodeDragStart', () => {
    // Each spec starts a drag; end it, or its source mislabels the next spec's drags.
    afterEach(() => window.dispatchEvent(new Event('dragend')));

    function dragStart(directive: FileDropAreaDirective): ExplorerItem[] {
        const setData = vi.fn();
        directive.onNodeDragStart({ dataTransfer: { setData, effectAllowed: '' }, stopPropagation: () => { } } as any);
        const [format, raw] = vi.mocked(setData).mock.lastCall;
        expect(format, 'the drag must use our own format').toBe(EXPLORER_DRAG_TYPE);
        return JSON.parse(raw).items;
    }

    // The payload used to be serialised live TreeNodes, carrying
    // parent/children cycles and object identity a JSON round-trip destroys.
    it('puts plain keys in dataTransfer, not live tree nodes', () => {
        const directive = makeDirective(['']);
        directive.item = fileItem('a/b/notes.txt');

        expect(dragStart(directive)).toEqual([
            { id: 'a/b/notes.txt', parentId: parentOf('a/b/notes.txt'), displayPath: 'a/b/notes.txt', name: 'notes.txt', isFolder: false, extension: '' },
        ]);
    });

    it('drags the whole selection when the dragged item is part of it', () => {
        const directive = makeDirective(['']);
        const selection = [fileItem('a/one.txt'), fileItem('a/two.txt')];
        directive.item = selection[0];
        directive.draggedItems = selection;

        expect(dragStart(directive).map(i => i.id)).toEqual(['a/one.txt', 'a/two.txt']);
    });

    it('drags only the dragged item when it is outside the selection', () => {
        const directive = makeDirective(['']);
        directive.item = fileItem('a/loner.txt');
        directive.draggedItems = [fileItem('a/one.txt')];

        expect(dragStart(directive).map(i => i.id)).toEqual(['a/loner.txt']);
    });

    it('puts the source storage on the drag beside the items', () => {
        const directive = makeDirective(['']);
        directive.item = fileItem('a/b/notes.txt');
        const setData = vi.fn();

        directive.onNodeDragStart({ dataTransfer: { setData, effectAllowed: '' }, stopPropagation: () => { } } as any);

        expect(JSON.parse(vi.mocked(setData).mock.lastCall[1]).source).toEqual(SOURCE);
    });

    // The DataTransfer is readable by any page the user drags onto, so it carries
    // only what the parser keeps -- never a bucket's permission or share flag.
    it('puts nothing but the storage identity on the wire', () => {
        const directive = makeDirective(['']);
        directive.storageDescriptor = {
            connectionId: 'conn-a', rootId: 'bucket-a', rootPrefix: 'team/',
            connector: 's3', permission: 'FULL', canManageAccess: true,
        } as any;
        directive.item = fileItem('a/b/notes.txt');
        const setData = vi.fn();

        directive.onNodeDragStart({ dataTransfer: { setData, effectAllowed: '' }, stopPropagation: () => { } } as any);

        expect(JSON.parse(vi.mocked(setData).mock.lastCall[1]).source)
            .toEqual({ connectionId: 'conn-a', rootId: 'bucket-a', rootPrefix: 'team/' });
    });

    // Every destination refuses a payload with no source, so a surface that was
    // handed no storage must start no drag at all.
    it('starts no drag when the surface has no storage', () => {
        const directive = makeDirective(['']);
        directive.storageDescriptor = null;
        directive.item = fileItem('a/b/notes.txt');
        const setData = vi.fn();

        directive.onNodeDragStart({ dataTransfer: { setData, effectAllowed: '' }, stopPropagation: () => { } } as any);

        expect(setData).not.toHaveBeenCalled();
    });

    // This PC's rows are files on this computer: the OS drags them, so another program can take
    // them, and the page's own drag is cancelled so nothing in the app reads it as a move.
    describe('on a connector that hands its drags to the OS', () => {
        function osDragging(started: boolean) {
            const connector = fakeConnector();
            connector.dragOut = vi.fn().mockReturnValue(started);
            const directive = newDirective(undefined, undefined, fakeRegistry(connector));
            directive.storageDescriptor = SOURCE;
            const selection = [fileItem('a/one.txt'), fileItem('a/two.txt')];
            directive.item = selection[0];
            directive.draggedItems = selection;
            const event = { dataTransfer: { setData: vi.fn(), effectAllowed: '' }, preventDefault: vi.fn(), stopPropagation: vi.fn() };
            directive.onNodeDragStart(event as any);
            return { connector, event, selection };
        }

        it('hands the whole selection to the OS, and starts no drag of its own', () => {
            const { connector, event, selection } = osDragging(true);
            expect(connector.dragOut).toHaveBeenCalledWith(SOURCE, selection);
            expect(event.preventDefault).toHaveBeenCalled();
            expect(event.dataTransfer.setData).not.toHaveBeenCalled();
        });

        it('keeps its own drag for rows the OS cannot take', () => {
            const { event } = osDragging(false);
            expect(event.preventDefault).not.toHaveBeenCalled();
            expect(event.dataTransfer.setData).toHaveBeenCalledWith(EXPLORER_DRAG_TYPE, expect.any(String));
        });

        it('refuses its own drag out dropped back onto a dragged folder or the one it came from', () => {
            const connector = fakeConnector();
            connector.dragOut = vi.fn().mockReturnValue(true);
            const dragOut = () => {
                const source = newDirective(undefined, undefined, fakeRegistry(connector));
                source.storageDescriptor = SOURCE;
                source.item = folderItem('a/proj/');
                source.draggedItems = [];
                source.onNodeDragStart({ dataTransfer: { setData: vi.fn() }, preventDefault: vi.fn(), stopPropagation: vi.fn() } as any);
            };
            const ontoItself = (path: string[], names = ['proj'], storage = SOURCE) => {
                const target = makeDirective(path);
                target.storageDescriptor = storage;
                return (target as any).ownDragOutOntoItself(itemsOf(...names.map(name => ({ name, isDirectory: true, isFile: false }))));
            };

            dragOut();
            expect(ontoItself(['', 'a/', 'a/proj/', 'a/proj/src/'])).toBe(true);
            dragOut();
            expect(ontoItself(['', 'a/'])).toBe(true);
            dragOut();
            expect(ontoItself(['', 'b/'])).toBe(false);
            dragOut();
            expect(ontoItself(['', 'a/proj/'], ['other'])).toBe(false);
            dragOut();
            expect(ontoItself(['', 'a/proj/'], ['proj'], OTHER_BUCKET)).toBe(false);
            dragOut();
            document.dispatchEvent(new Event('pointerdown'));
            expect(ontoItself(['', 'a/proj/'])).toBe(false);
        });
    });
});

function namedFile(name: string, content: string): any {
    return {
        name,
        isFile: true,
        isDirectory: false,
        file: (cb: (file: File) => void) => cb(new File([content], name)),
    };
}

function namedDir(name: string, children: any[]): any {
    let served = false;
    return {
        name,
        isFile: false,
        isDirectory: true,
        createReader: () => ({
            readEntries: (cb: (entries: any[]) => void) => {
                if (served)
                    return cb([]);
                served = true;
                cb(children);
            },
        }),
    };
}

function itemsOf(...entries: any[]): DataTransferItemList {
    const items: any = { length: entries.length };
    entries.forEach((entry, i) => items[i] = {
        webkitGetAsEntry: () => entry,
        getAsFile: () => entry.isFile ? new File(['A'], entry.name) : null,
    });
    return items as DataTransferItemList;
}

function withEmitter() {
    const directive = newDirective();
    directive.dropTargetPath = [''];
    directive.draggedItems = [];
    const emit = vi.fn();
    directive.uploadingFileDrop = { emit } as any;
    return { directive, emit };
}

describe('FileDropAreaDirective.getAllFilesOfDirectoryRecursive', () => {
    it('flattens a 3-level tree into FileHandle[] with correct relative paths', async () => {
        const { directive, emit } = withEmitter();
        const tree = namedDir('root', [
            namedFile('a.txt', 'A'),
            namedDir('sub', [
                namedFile('b.txt', 'B'),
                namedDir('deeper', [
                    namedFile('c.txt', 'C'),
                ]),
            ]),
        ]);


        directive.processDroppedDataTransferItems(itemsOf(tree));

        expect(emit).toHaveBeenCalledTimes(1);
        const files: FileHandle[] = await vi.mocked(emit).mock.lastCall[0];
        const paths = files.map(f => f.relativePath).sort();
        expect(paths).toEqual(['root/a.txt', 'root/sub/b.txt', 'root/sub/deeper/c.txt']);
    });
});

describe('FileDropAreaDirective.processDroppedDataTransferItems', () => {
    // An empty folder's row is re-created as its listing settles, so files must not wait.
    it('hands plain files over during the drop, before the row can go', async () => {
        const { directive, emit } = withEmitter();

        directive.processDroppedDataTransferItems(itemsOf({ name: 'a.txt', isFile: true, isDirectory: false }));
        directive.ngOnDestroy();

        expect(emit).toHaveBeenCalledTimes(1);
        expect((await vi.mocked(emit).mock.lastCall[0]).map((f: FileHandle) => f.file.name)).toEqual(['a.txt']);
    });

    it('hands the drop over at once and its files once a folder still being read is read, even after the row went', async () => {
        const { directive, emit } = withEmitter();
        let answer: ((entries: any[]) => void) | null = null;
        let served = false;
        const slowFolder = {
            name: 'dir', isFile: false, isDirectory: true,
            createReader: () => ({
                readEntries: (cb: (entries: any[]) => void) => {
                    if (served) {
                        cb([]);
                        return;
                    }
                    served = true;
                    answer = cb;
                },
            }),
        };

        directive.processDroppedDataTransferItems(itemsOf({ name: 'a.txt', isFile: true, isDirectory: false }, slowFolder));
        expect(emit).toHaveBeenCalledTimes(1);
        let files: FileHandle[] | null = null;
        void vi.mocked(emit).mock.lastCall[0].then((f: FileHandle[]) => files = f);
        directive.ngOnDestroy();
        await Promise.resolve();
        expect(files, 'the folder is still being read').toBeNull();

        answer!([namedFile('b.txt', 'B')]);
        await Promise.resolve();

        expect(emit).toHaveBeenCalledTimes(1);
        expect(files.map((f: FileHandle) => f.relativePath).sort()).toEqual(['', 'dir/b.txt']);
    });

    it('hands a folder read at once over in one batch with the files beside it', async () => {
        const { directive, emit } = withEmitter();

        directive.processDroppedDataTransferItems(itemsOf(namedDir('dir', [namedFile('b.txt', 'B')]), { name: 'a.txt', isFile: true, isDirectory: false }));

        expect(emit).toHaveBeenCalledTimes(1);
        expect((await vi.mocked(emit).mock.lastCall[0]).map((f: FileHandle) => f.relativePath).sort()).toEqual(['', 'dir/b.txt']);
    });
});

// A drag gesture that starts on a checkbox must not drag the row.
// Chromium picks the drag source by walking UP from the mousedown target to the
// first draggable=true ancestor, so draggable="false" on the cell does not stop
// it — verified empirically; only clearing it on the row itself does.
describe('FileDropAreaDirective row-drag suppression', () => {
    function makeRow(): {
        row: HTMLElement;
        checkbox: HTMLElement;
        name: HTMLElement;
    } {
        const row = document.createElement('tr');
        row.draggable = true;

        const checkboxCell = document.createElement('td');
        checkboxCell.setAttribute('data-no-row-drag', '');
        const checkbox = document.createElement('div');
        checkboxCell.appendChild(checkbox);

        const nameCell = document.createElement('td');
        const name = document.createElement('span');
        nameCell.appendChild(name);

        row.appendChild(checkboxCell);
        row.appendChild(nameCell);
        return { row, checkbox, name };
    }

    function directiveOn(row: HTMLElement): FileDropAreaDirective {
        const directive = newDirective(new ElementRef(row));
        directive.item = fileItem('a/file.txt');
        directive.draggedItems = [];
        return directive;
    }

    it('clears draggable when the gesture starts inside the checkbox cell', () => {
        const { row, checkbox } = makeRow();
        const directive = directiveOn(row);

        directive.onRowMouseDown({ target: checkbox } as unknown as MouseEvent);

        expect(row.draggable).toBe(false);
    });

    it('restores draggable when the gesture starts anywhere else in the row', () => {
        const { row, checkbox, name } = makeRow();
        const directive = directiveOn(row);

        directive.onRowMouseDown({ target: checkbox } as unknown as MouseEvent);
        directive.onRowMouseDown({ target: name } as unknown as MouseEvent);

        expect(row.draggable).toBe(true);
    });

    // The two-pane view's empty-message row is a drop target with no item, and
    // must not be turned INTO a drag source by this handler.
    it('leaves a non-draggable drop target alone when it has no item', () => {
        const { row, name } = makeRow();
        row.draggable = false;
        const directive = directiveOn(row);
        directive.item = null;

        directive.onRowMouseDown({ target: name } as unknown as MouseEvent);

        expect(row.draggable).toBe(false);
    });
});

// A move needs a write at the destination and a DELETE at the source. Both used to be read
// from the destination row, which allows a move out of a read-only folder and refuses one out
// of a writable folder as soon as the two rows hold different levels.
describe('FileDropAreaDirective permission gate', () => {
    let directive: FileDropAreaDirective;
    let messages: MockedObject<AppMessagesService>;

    beforeEach(() => {
        // The drag source is page state, cleared by a dragend on the window. A spec that called
        // onNodeDragStart and never ended the drag (this file's, folder-tree's) leaves one set,
        // and in a random order that made a move here land as a copy.
        window.dispatchEvent(new Event('dragend'));
        messages = messagesStub();
        directive = newDirective(new ElementRef(document.createElement('div')), messages);
        directive.dropTargetPath = ['', 'dst/'];
        // One connection on both sides, or the move lands as a copy and never reaches
        // the source's delete right at all.
        directive.storageDescriptor = SOURCE;
    });

    /**
     * Mounts the directive on a FOLDER row at `permission`. A folder row is both the drag source
     * and the destination, because a drop on one lands inside it — which is why the two inputs
     * take the same level here. On a file row they differ, and only the view can say so.
     */
    const onFolderRowAt = (permission?: PlacePermission): void => {
        directive.item = { ...folderItem('dst/'), permission };
        directive.destinationPermission = permission;
    };

    interface DragOptions {
        ctrlKey?: boolean;
        source?: unknown;
        /** The level on the dragged item, i.e. where the objects would leave from. */
        sourcePermission?: PlacePermission;
        /** False models a real dragover, where every browser blanks getData(). */
        readable?: boolean;
    }

    const dragEvent = (type: string, options: DragOptions = {}) => {
        const { ctrlKey = false, source = SOURCE, sourcePermission, readable = true } = options;
        const event = new DragEvent(type, { ctrlKey, bubbles: true, cancelable: true });
        const payload = JSON.stringify({
            source,
            // Needs the current shape: a payload without a string `id` is dropped by the
            // stale-bundle guard before the permission check, which would make the
            // refused-drop test below pass with the gate deleted.
            items: [{ id: 'a.txt', parentId: '', displayPath: 'a.txt',
                    name: 'a.txt', isFolder: false, extension: 'txt',
                    ...(sourcePermission ? { permission: sourcePermission } : {}) }],
        });
        Object.defineProperty(event, 'dataTransfer', {
            value: {
                dropEffect: '', types: [EXPLORER_DRAG_TYPE],
                // Keyed on the argument: a stub that answers every format would hide
                // the gate reading a format the drag no longer carries.
                getData: (format: string) => readable && format === EXPLORER_DRAG_TYPE ? payload : '',
            },
        });
        return event;
    };

    it('shows no drop cursor over a read-only row', () => {
        onFolderRowAt('READ');
        const event = dragEvent('dragover');
        directive.onNodeDragOver(event);
        expect(event.dataTransfer.dropEffect).toBe('none');
    });

    it('permits a ctrl-copy over a row that may be written but not deleted from', () => {
        onFolderRowAt('WRITE');
        const event = dragEvent('dragover', { ctrlKey: true });
        directive.onNodeDragOver(event);
        expect(event.dataTransfer.dropEffect).toBe('copy');
    });

    // The limitation stated on permits(): the source half of a move cannot be read here, so
    // the cursor promises a move the drop may still refuse. Locked in so a future reader
    // does not mistake it for the source gate working.
    it('still shows a move cursor while the drag payload is unreadable', () => {
        onFolderRowAt('FULL');
        const event = dragEvent('dragover', { sourcePermission: 'READ', readable: false });
        directive.onNodeDragOver(event);
        expect(event.dataTransfer.dropEffect).toBe('move');
    });

    // Dragged text or a link drops nothing, so the badge must not promise an upload.
    it('labels only a drag of files as an upload', () => {
        onFolderRowAt('FULL');
        const over = (types: string[]) => directive.onNodeDragOver(typedDragEvent('dragover', types));

        over(['Files']);
        expect(dropBadge()?.textContent).toBe('Upload here');
        over(['text/plain']);
        expect(dropBadge().style.display).toBe('none');
    });

    it('refuses a move out of a read-only source, however writable the destination row', () => {
        onFolderRowAt('FULL');
        const emitted = vi.fn();
        directive.existingFileDrop.subscribe(emitted);

        directive.onNodeDrop(dragEvent('drop', { sourcePermission: 'READ' }));

        expect(emitted).not.toHaveBeenCalled();
    });

    // The source half is unreadable until the drop, so the cursor promised this move. A
    // silent return then reads as the app having broken, which is the failure the whole
    // gate exists to remove.
    it('says why a move out of a read-only source was refused', () => {
        onFolderRowAt('FULL');

        directive.onNodeDrop(dragEvent('drop', { sourcePermission: 'READ' }));

        expect(messages.showWarn).toHaveBeenCalledWith('You have read only access to the items you dragged — nothing was moved.');
    });

    it('says a browse-only source cannot be moved out of either', () => {
        onFolderRowAt('FULL');

        directive.onNodeDrop(dragEvent('drop', { sourcePermission: 'NONE' }));

        expect(messages.showWarn).toHaveBeenCalledWith('You can browse the items you dragged but not change anything'
            + ' — nothing was moved.');
    });

    // The destination half IS readable during dragover, so the cursor already showed
    // 'none' there and a toast on top of it would explain what the user just saw.
    it('stays silent when it is the destination that refuses', () => {
        onFolderRowAt('READ');

        directive.onNodeDrop(dragEvent('drop', { sourcePermission: 'FULL' }));

        expect(messages.showWarn).not.toHaveBeenCalled();
    });

    it('says nothing about a move it allows', () => {
        onFolderRowAt('FULL');

        directive.onNodeDrop(dragEvent('drop', { sourcePermission: 'FULL' }));

        expect(messages.showWarn).not.toHaveBeenCalled();
    });

    // The other half of the asymmetry: the destination needs a write, not a delete, so a
    // WRITE row accepts a move whose source may delete.
    it('allows a move out of a source that may delete into a row that may be written', () => {
        onFolderRowAt('WRITE');
        const emitted = vi.fn();
        directive.existingFileDrop.subscribe(emitted);

        directive.onNodeDrop(dragEvent('drop', { sourcePermission: 'FULL' }));

        expect(emitted).toHaveBeenCalledTimes(1);
        expect(vi.mocked(emitted).mock.lastCall[0].handle.action).toBe('move');
    });

    // An optimistic splice synthesises a row with no level of its own, and the connection
    // maximum is the only answer left for the side the objects would leave from. Skipping it
    // makes the source check answer "unrestricted" and offers a move whose delete half 403s.
    it('weighs the connection maximum for a dragged row carrying no level', () => {
        directive.destinationPermission = 'FULL';
        directive.connectionPermission = 'WRITE';
        const emitted = vi.fn();
        directive.existingFileDrop.subscribe(emitted);

        directive.onNodeDrop(dragEvent('drop'));

        expect(emitted).not.toHaveBeenCalled();
    });

    it('still allows the move where the connection maximum permits a delete', () => {
        directive.destinationPermission = 'FULL';
        directive.connectionPermission = 'FULL';
        const emitted = vi.fn();
        directive.existingFileDrop.subscribe(emitted);

        directive.onNodeDrop(dragEvent('drop'));

        expect(emitted).toHaveBeenCalledTimes(1);
        expect(vi.mocked(emitted).mock.lastCall[0].handle.action).toBe('move');
    });

    it('takes no delete right from the source for a ctrl-copy', () => {
        onFolderRowAt('FULL');
        const emitted = vi.fn();
        directive.existingFileDrop.subscribe(emitted);

        directive.onNodeDrop(dragEvent('drop', { ctrlKey: true, sourcePermission: 'READ' }));

        expect(emitted).toHaveBeenCalledTimes(1);
        expect(vi.mocked(emitted).mock.lastCall[0].handle.action).toBe('copy');
    });

    // A drag out of another connection lands as a copy whatever the gesture asked for, so
    // gating it on the source's delete right would refuse a legal copy outright.
    it('accepts a move drag out of a read-only connection, which lands as a copy', () => {
        onFolderRowAt('FULL');
        const emitted = vi.fn();
        directive.existingFileDrop.subscribe(emitted);

        directive.onNodeDrop(dragEvent('drop', { source: OTHER_CONNECTION, sourcePermission: 'READ' }));

        expect(emitted).toHaveBeenCalledTimes(1);
        expect(vi.mocked(emitted).mock.lastCall[0].handle.action).toBe('copy');
    });

    // The only place a real drop reaches the parser. Any page can put our format on a
    // drag, and the emitted source becomes the descriptor the transfer reads from.
    it('keeps nothing but the storage identity off a dropped payload', () => {
        onFolderRowAt('FULL');
        const emitted = vi.fn();
        directive.existingFileDrop.subscribe(emitted);

        directive.onNodeDrop(dragEvent('drop', { sourcePermission: 'FULL', source: {
                connectionId: 'conn-a', rootId: 'bucket-a',
                connector: 'drive', permission: 'FULL', canManageAccess: true,
            } }));

        expect(emitted).toHaveBeenCalledTimes(1);
        expect(vi.mocked(emitted).mock.lastCall[0].source)
            .toEqual({ connectionId: 'conn-a', rootId: 'bucket-a' });
    });

    // An OS-file drop with an empty item list emits nothing regardless of the gate, so the
    // drop carries a file for the assertion to mean anything.
    const osFileDrop = (): DragEvent => osFileDragEvent('drop');

    it('refuses an OS-file drop into a read-only row', fakeAsync(() => {
        onFolderRowAt('READ');
        const emitted = vi.fn();
        directive.uploadingFileDrop.subscribe(emitted);
        directive.onNodeDrop(osFileDrop());
        expect(emitted).not.toHaveBeenCalled();
    }));

    it('accepts an OS-file drop into a writable row', fakeAsync(() => {
        onFolderRowAt('WRITE');
        const emitted = vi.fn();
        directive.uploadingFileDrop.subscribe(emitted);
        directive.onNodeDrop(osFileDrop());
        expect(emitted).toHaveBeenCalledTimes(1);
    }));

    // A row with no listing behind it — the two-pane empty-message row — has no level of
    // its own, and must fall back to the connection's rather than to "unrestricted".
    it('falls back to the connection level on a row carrying none', fakeAsync(() => {
        directive.item = null;
        directive.destinationPermission = undefined;
        directive.connectionPermission = 'READ';
        const emitted = vi.fn();
        directive.uploadingFileDrop.subscribe(emitted);
        directive.onNodeDrop(osFileDrop());
        expect(emitted).not.toHaveBeenCalled();
    }));

    it('lets the row overrule a connection level it is stricter than', fakeAsync(() => {
        onFolderRowAt('READ');
        directive.connectionPermission = 'FULL';
        const emitted = vi.fn();
        directive.uploadingFileDrop.subscribe(emitted);
        directive.onNodeDrop(osFileDrop());
        expect(emitted).not.toHaveBeenCalled();
    }));

    // Zoom and Webex rows are FULL, yet the connector takes no writes (`connectorNeverWrites`).
    describe('on a connector that never writes', () => {
        beforeEach(() => {
            directive = newDirective(new ElementRef(document.createElement('div')), messages, registryOf({ ...FAKE_CAPABILITIES, write: false }));
            directive.dropTargetPath = ['', 'dst/'];
            directive.storageDescriptor = SOURCE;
            onFolderRowAt('FULL');
        });

        afterEach(() => hideDropBadge());

        it('shows no drop cursor, badge or highlight over a FULL row', () => {
            const files = osFileDragEvent('dragover');
            directive.onNodeDragOver(files);
            expect(files.dataTransfer.dropEffect).toBe('none');
            const copy = dragEvent('dragover', { source: OTHER_CONNECTION });
            directive.onNodeDragOver(copy);
            expect(copy.dataTransfer.dropEffect).toBe('none');
            expect(dropBadge()?.style.display ?? 'none', 'no badge promises a drop').toBe('none');
            directive.onNodeDragEnter(osFileDragEvent('dragenter'));
            expect((directive as any).el.nativeElement.classList).not.toContain(DRAG_OVER_CLASS);
        });

        it('emits neither an upload nor a copy', fakeAsync(() => {
            const uploads = vi.fn();
            const copies = vi.fn();
            directive.uploadingFileDrop.subscribe(uploads);
            directive.existingFileDrop.subscribe(copies);
            directive.onNodeDrop(osFileDrop());
            directive.onNodeDrop(dragEvent('drop', { source: OTHER_CONNECTION }));
            tick(200);
            expect(uploads).not.toHaveBeenCalled();
            expect(copies).not.toHaveBeenCalled();
        }));
    });
});

describe('FileDropAreaDirective.processDroppedDataTransferData — payload from a stale bundle', () => {

    // A drag from a tab on an older bundle arrives without an id.
    it('ignores a payload that predates the id field', () => {
        const directive = makeDirective(['', 'team/', 'team/docs/']);
        const legacy = [{ key: 'a/x.txt', name: 'x.txt', isFolder: false, extension: 'txt' }];

        expect(() => (directive as any).processDroppedDataTransferData({ source: SOURCE, items: legacy }, 'move')).not.toThrow();
        expect((directive.existingFileDrop as any).emit).not.toHaveBeenCalled();
    });

    // Rule 2 reads parentId, and undefined === '' is false, so a payload missing it
    // would slip past the guard and land back where it already is.
    it('ignores a payload carrying an id but no parentId', () => {
        const directive = makeDirective(['']);

        directive['processDroppedDataTransferData']({ source: SOURCE, items: [{ id: 'a.txt' } as any] }, 'copy');

        expect((directive.existingFileDrop as any).emit).not.toHaveBeenCalled();
    });
});

// A drag carrying neither our format nor files must not fall into the OS-file path:
// its poll stops only once a file arrives, and a string item yields none.
describe('FileDropAreaDirective drops that carry no files', () => {
    function directiveWithFullAccess(): FileDropAreaDirective {
        const directive = makeDirective(['', 'dst/']);
        directive.uploadingFileDrop = spyObj('emitter', ['emit']) as any;
        directive.connectionPermission = 'FULL';
        return directive;
    }

    function dropWith(types: string[], data: Record<string, string>, items: any): DragEvent {
        const event = new DragEvent('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'dataTransfer', {
            value: { types, items, getData: (format: string) => data[format] ?? '' },
        });
        return event;
    }

    // fakeAsync fails a test on any periodic timer still queued at its end.
    it('ignores a drag carrying only text, and leaves nothing running', fakeAsync(() => {
        const directive = directiveWithFullAccess();

        const event = dropWith(['text/plain'], { 'text/plain': 'copied from another app' }, { length: 0 });
        expect(() => directive.onNodeDrop(event)).not.toThrow();

        expect((directive.existingFileDrop as any).emit).not.toHaveBeenCalled();
        expect((directive.uploadingFileDrop as any).emit).not.toHaveBeenCalled();
    }));

    it('emits nothing for a file item it cannot read, and leaves nothing running', fakeAsync(() => {
        const directive = directiveWithFullAccess();
        // webkitGetAsEntry() is null for a string item, so nothing is collected.
        const stringItem = { webkitGetAsEntry: () => null, getAsFile: () => null } as any;

        directive.onNodeDrop(dropWith(['Files'], {}, { length: 1, 0: stringItem }));

        expect((directive.uploadingFileDrop as any).emit).not.toHaveBeenCalled();
    }));
});

@Component({
    template: `<div appFileDropArea [storageDescriptor]="scope" [dropTargetPath]="['', 'dst/']"
                    destinationPermission="FULL"></div>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class DropHostComponent {
    scope = SOURCE;
}

// The directive sits on every tree-table and folder-tree row, and dragover repeats many times a
// second for the whole drag; one that only writes the DOM must not cost a change-detection pass.
describe('FileDropAreaDirective in the Angular zone', () => {
    let host: HTMLElement;

    beforeEach(() => {
        // A drag another spec started and never ended would make this move land as a copy.
        window.dispatchEvent(new Event('dragend'));
        TestBed.configureTestingModule({
            declarations: [DropHostComponent, FileDropAreaDirective],
            providers: [
                { provide: AppMessagesService, useValue: messagesStub() },
                { provide: ConnectorRegistry, useValue: registryOf() },
            ],
        });
        const fixture = TestBed.createComponent(DropHostComponent);
        fixture.detectChanges();
        host = fixture.debugElement.query(By.directive(FileDropAreaDirective)).nativeElement;
    });

    afterEach(() => hideDropBadge());

    function drag(type: string, types: string[]): DragEvent {
        const event = typedDragEvent(type, types);
        host.dispatchEvent(event);
        return event;
    }

    it('runs no change detection for a drag over a row', () => {
        let highlighted = false;
        let over: DragEvent;
        const passes = passesDuring(TestBed.inject(NgZone), () => {
            drag('dragenter', ['Files']);
            highlighted = host.classList.contains(DRAG_OVER_CLASS);
            over = drag('dragover', ['Files']);
            drag('dragover', ['Files']);
            drag('dragleave', ['Files']);
        });

        expect(passes).toBe(0);
        // Still handled, only outside the zone: the row lights up and goes dark again, the drop
        // is claimed and the badge says so.
        expect(highlighted).toBe(true);
        expect(host.classList).not.toContain(DRAG_OVER_CLASS);
        expect(over.defaultPrevented).toBe(true);
        expect(over.dataTransfer.dropEffect).toBe('move');
        expect(dropBadge().textContent).toBe('Upload here');
    });

    it('stops listening once destroyed', () => {
        TestBed.resetTestingModule();

        expect(drag('dragover', ['Files']).defaultPrevented).toBe(false);
    });
});
