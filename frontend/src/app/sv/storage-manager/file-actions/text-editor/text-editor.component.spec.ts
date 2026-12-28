import type { MockedObject } from 'vitest';
import { BrowserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';
import { TestBed, ComponentFixture, fakeAsync, tick } from '@angular/core/testing';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { storageRef } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { map, NEVER, Observable, throwError, of, Subject } from 'rxjs';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ConfirmationService, MessageService } from 'primeng/api';
import { PARTIAL_READ_BYTES, TextEditorComponent } from './text-editor.component';
import { TEXT_GUARD_BYTES } from './text-guard';
import { FileDownloaderService } from '../file-downloader/file-downloader.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ViewerHost } from '../file-viewer/viewer-host';
import { StoredFile, WriteConflict } from '../../service/dto/stored-file';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { TextEditorChanges } from './text-editor-changes.service';
import { ExplorerChange } from '../../common/explorer-change';
import { environment } from '../../../../../environments/environment';
import { spyObj } from '../../../../../testing/spy-obj';

describe('TextEditorComponent', () => {
    afterEach(() => { preferences = undefined; });

    let component: TextEditorComponent;
    let fixture: ComponentFixture<TextEditorComponent>;
    let s3ServiceSpy: MockedObject<Connector>;
    let messageServiceSpy: MockedObject<MessageService>;
    let host: MockedObject<ViewerHost>;
    let dialogRef: DynamicDialogRef;
    let downloader: MockedObject<FileDownloaderService>;
    let preferences: FakeKeyValueStorage;

    const storageDescriptor = { connectionId: 'c1', rootId: 'my-bucket' } as any;
    // A listed file's size comes with it; an event without one is the unknown-size case.
    const fileViewEvent = { key: 'readme.txt', extension: 'txt', edit: false, storageDescriptor, size: 11 };

    /** A string stands for a UTF-8 file with no version; a StoredFile is passed as it is. */
    const asFile = (read: Observable<string | StoredFile>): Observable<StoredFile> => read.pipe(map(r => typeof r === 'string' ? { bytes: new TextEncoder().encode(r) } : r));

    function configureTestBed(read: Observable<string | StoredFile>, event: any = fileViewEvent, prepare: (connector: MockedObject<Connector>) => void = () => undefined) {
        host = spyObj<ViewerHost>('ViewerHost', ['setLoading', 'fail', 'openLinked']);
        s3ServiceSpy = fakeConnector();
        s3ServiceSpy.readFile.mockReturnValue(asFile(read));
        prepare(s3ServiceSpy);
        messageServiceSpy = spyObj<MessageService>('MessageService', ['add']);
        dialogRef = { close: vi.fn() } as any;
        downloader = spyObj<FileDownloaderService>('FileDownloaderService', ['download']);
        preferences ??= new FakeKeyValueStorage();

        TestBed.configureTestingModule({
            declarations: [TextEditorComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ConnectorRegistry, useValue: fakeRegistry(s3ServiceSpy) },
                { provide: MessageService, useValue: messageServiceSpy },
                AppMessagesService,
                ConfirmationService,
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackTextFileSaved']) },
                { provide: FileDownloaderService, useValue: downloader },
                { provide: DynamicDialogConfig, useValue: { data: { event } } },
                { provide: DynamicDialogRef, useValue: dialogRef },
                { provide: ViewerHost, useValue: host },
                { provide: KeyValueStorage, useValue: preferences },
            ],
        });

        fixture = TestBed.createComponent(TextEditorComponent);
        component = fixture.componentInstance;
        // ngOnInit is triggered by detectChanges but constructor already called loadContent
    }

    it('sets content and lifts the window\'s spinner on successful loadContent', () => {
        configureTestBed(of('hello world'));
        fixture.detectChanges();
        expect(component.content).toBe('hello world');
        expect(vi.mocked(host.setLoading).mock.calls).toEqual([[true], [false]]);
    });

    const eventAt = (permission?: string) => ({
        key: 'a.txt',
        extension: 'txt',
        size: 5,
        edit: true,
        storageDescriptor: { connectionId: 'c1', rootId: 'b1', permission },
    }) as any;

    describe('on a read-only connection', () => {
        beforeEach(() => {
            configureTestBed(of('hello'), eventAt('READ'));
            fixture.detectChanges();
            component['editor'] = { updateOptions: vi.fn() } as any;
        });

        it('opens read-only when the connection is read-only, whatever the event asked for', () => {
            expect(component.isEditorReadOnly).toBe(true);
        });

        it('withholds the escalation button, which would otherwise undo the force', () => {
            expect(component.canAllowEdit).toBe(false);
            expect(fixture.nativeElement.querySelector('button[label="Allow edit"]')).toBeNull();
        });

        it('ignores allowEdit even if it is reached some other way', () => {
            component.allowEdit();
            expect(component.isEditorReadOnly).toBe(true);
        });

        // Monaco stays read-only either way; without this the editor simply refuses to
        // unlock with nothing on screen saying why.
        it('says why the editor cannot be unlocked', () => {
            const banner = fixture.nativeElement.querySelector('[data-testid="editor-readonly-banner"]');
            expect(banner).not.toBeNull();
            expect(banner.textContent.trim()).toBe('You have read only access to this file');
        });
    });

    // A file opened for viewing on a writable connection is read-only by the user's own
    // choice, and a banner there would announce a restriction that does not exist.
    it('shows no banner when nothing is withheld', () => {
        configureTestBed(of('hello'), { ...eventAt('FULL'), edit: false });
        fixture.detectChanges();

        expect(component.isEditorReadOnly, 'precondition').toBe(true);
        expect(fixture.nativeElement.querySelector('[data-testid="editor-readonly-banner"]')).toBeNull();
    });

    it('spells out a browse-only level rather than calling it access', () => {
        configureTestBed(of('hello'), eventAt('NONE'));
        fixture.detectChanges();

        expect(component.denyReason).toBe('You can view this file but not change it');
    });

    it('still opens for editing when the connection allows writes', () => {
        configureTestBed(of('hello'), eventAt('WRITE'));
        fixture.detectChanges();
        expect(component.isEditorReadOnly).toBe(false);
        expect(component.canAllowEdit).toBe(true);
    });

    it('opens read-only on a READ object inside a FULL connection', () => {
        configureTestBed(of('hello'), { ...eventAt('FULL'), permission: 'READ' });
        fixture.detectChanges();
        expect(component.canAllowEdit).toBe(false);
        expect(component.isEditorReadOnly).toBe(true);
    });

    it('falls back to the connection level when the event carries no object level', () => {
        configureTestBed(of('hello'), eventAt('FULL'));
        fixture.detectChanges();
        expect(component.canAllowEdit).toBe(true);
        expect(component.isEditorReadOnly).toBe(false);
    });

    // A .gz shown decompressed is not the stored object: saving would write text over it.
    it('never unlocks a view of something other than the stored object, and says why', () => {
        const reason = "Shown decompressed from app.log.gz, so it can't be edited here";
        configureTestBed(of('hello'), { ...eventAt('FULL'), readOnlyReason: reason });
        fixture.detectChanges();

        expect(component.isEditorReadOnly).toBe(true);
        expect(component.canAllowEdit).toBe(false);
        expect(fixture.nativeElement.querySelector('[data-testid="editor-readonly-banner"]').textContent).toContain(reason);
    });

    // A public link's file: the window's Read-only chip says so, and the reader can do nothing about it.
    it('raises no banner where the place itself is read-only, and still never unlocks', () => {
        configureTestBed(of('hello'), { ...eventAt('FULL'), readOnlyReason: 'Shared with you to view and download',
            readOnlyPlace: true });
        fixture.detectChanges();

        expect(component.isEditorReadOnly).toBe(true);
        expect(component.canAllowEdit).toBe(false);
        expect(fixture.nativeElement.querySelector('[data-testid="editor-readonly-banner"]')).toBeNull();
    });

    describe('in the viewer window', () => {
        // One spinner per file, and it is the window's.
        it('holds the window\'s spinner while the file is read', () => {
            const reading = new Subject<string>();
            configureTestBed(reading);
            fixture.detectChanges();

            expect(host.setLoading).toHaveBeenCalledTimes(1);

            expect(host.setLoading).toHaveBeenCalledWith(true);

            reading.next('hello');
            expect(host.setLoading).toHaveBeenCalledWith(false);
        });

        it('hands a failed read to the window, which shows the reason and Download', () => {
            configureTestBed(throwError(() => ({ message: 'Access Denied' })));
            const toast = TestBed.inject(MessageService) as MockedObject<MessageService>;
            fixture.detectChanges();

            expect(host.fail).toHaveBeenCalledTimes(1);

            expect(host.fail).toHaveBeenCalledWith('Failed to load content: Access Denied');
            expect(toast.add).not.toHaveBeenCalled();
        });

        it('hands the window a read the browser refused, for it to offer the CORS fix', () => {
            const refused = new BrowserReadBlocked({ connectionId: 'c', rootId: 'b' }, 'a.txt', 'https://link');
            configureTestBed(throwError(() => refused));
            fixture.detectChanges();

            expect(host.fail).toHaveBeenCalledTimes(1);

            expect(host.fail).toHaveBeenCalledWith(expect.any(String), { blocked: refused });
        });

        it('saves nothing inside a folder whose delete is running, and says why', () => {
            configureTestBed(of('hello'), { ...eventAt('FULL'), key: 'team/a.txt' });
            fixture.detectChanges();
            const deletions = TestBed.inject(FolderDeletions);
            const team = { id: 'team/', parentId: '', name: 'team', isFolder: true } as ExplorerItem;
            deletions.start(storageRef(eventAt('FULL').storageDescriptor), team);
            const after = vi.fn();

            component.save(after);
            deletions.end(storageRef(eventAt('FULL').storageDescriptor), team);

            expect(s3ServiceSpy.writeFile).not.toHaveBeenCalled();
            expect(after).toHaveBeenCalledTimes(1);
            expect(after).toHaveBeenCalledWith(false);
            expect(messageServiceSpy.add).toHaveBeenCalledWith(expect.objectContaining({
                summary: 'team is being deleted. Try again once it has finished.',
            }));
        });

        it('lifts the spinner when a save fails, leaving the edits to save again', () => {
            configureTestBed(of('hello'), eventAt('FULL'));
            fixture.detectChanges();
            s3ServiceSpy.writeFile.mockReturnValue(throwError(() => new Error('boom')));

            component.save();

            expect(vi.mocked(host.setLoading).mock.lastCall).toEqual([false]);
            expect(component.isContentSavingNow).toBe(false);
        });
    });

    describe('canLeave', () => {
        it('lets the window go when nothing changed', async () => {
            configureTestBed(of('hello'), eventAt('FULL'));
            fixture.detectChanges();

            expect(await component.canLeave()).toBe(true);
        });

        it('asks before unsaved changes are dropped, and stays on a no', async () => {
            configureTestBed(of('hello'), eventAt('FULL'));
            fixture.detectChanges();
            await contentArrives();
            component.content = 'hello, edited';
            const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm').mockImplementation((c: any) => { c.reject(); return null as any; });

            expect(await component.canLeave()).toBe(false);
            expect(confirm).toHaveBeenCalledTimes(1);
        });

        it('lets the window go when a change was undone', async () => {
            configureTestBed(of('hello'), eventAt('FULL'));
            fixture.detectChanges();
            await contentArrives();
            component.content = 'hello, edited';
            component.content = 'hello';
            const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm').mockImplementation(() => undefined);

            expect(await component.canLeave()).toBe(true);
            expect(confirm).not.toHaveBeenCalled();
        });

        it('goes on a yes', async () => {
            configureTestBed(of('hello'), eventAt('FULL'));
            fixture.detectChanges();
            await contentArrives();
            component.content = 'hello, edited';
            vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm').mockImplementation(() => {
                component.answer('discard');
                return null as any;
            });

            expect(await component.canLeave()).toBe(true);
        });
    });

    /** The head is decoded from a Blob, which is a promise of its own. */
    async function contentArrives(): Promise<void> {
        for (let i = 0; i < 100 && component.content === undefined; i++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
    }

    describe('over the size guard', () => {
        const large = { ...eventAt('FULL'), key: 'big.log', name: 'big.log', size: TEXT_GUARD_BYTES + 1 };

        beforeEach(() => {
            configureTestBed(of('whole file'), large);
            fixture.detectChanges();
        });

        it('reads nothing until the user chooses, and offers the two ways out', () => {
            expect(s3ServiceSpy.readFile).not.toHaveBeenCalled();
            expect(s3ServiceSpy.downloadStream).not.toHaveBeenCalled();
            expect(component.awaitingSizeChoice).toBe(true);
            expect(fixture.nativeElement.querySelector('[data-testid="text-size-guard"]')).not.toBeNull();
            expect(fixture.nativeElement.querySelector('ngx-monaco-editor')).toBeNull();
            expect(component.canAllowEdit).toBe(false);
        });

        it('reads only the head through the connector, read-only, and says it is partial', async () => {
            s3ServiceSpy.readHead.mockReturnValue(of(new Blob(['the first part'])));
            component.openPartial();
            await contentArrives();
            fixture.detectChanges();

            expect(s3ServiceSpy.readHead).toHaveBeenCalledWith(large.storageDescriptor, 'big.log', PARTIAL_READ_BYTES);
            expect(s3ServiceSpy.readFile).not.toHaveBeenCalled();
            expect(component.content).toBe('the first part');
            expect(component.isEditorReadOnly).toBe(true);
            expect(component.canAllowEdit).toBe(false);
            expect(fixture.nativeElement.querySelector('button[label="Allow edit"]')).toBeNull();
            const banner = fixture.nativeElement.querySelector('[data-testid="editor-readonly-banner"]');
            expect(banner.textContent).toContain('Showing only the first');
        });

        it('stays read-only even when the menu asked to edit', () => {
            s3ServiceSpy.readHead.mockReturnValue(of(new Blob(['head'])));
            component.openPartial();
            component.allowEdit();
            expect(component.isEditorReadOnly).toBe(true);
        });

        it('falls back to the download stream, cut off at the head, where the connector has no ranged read', async () => {
            s3ServiceSpy.readHead = undefined;
            let cancelled = false;
            const bytes = new TextEncoder().encode('x'.repeat(PARTIAL_READ_BYTES + 10));
            s3ServiceSpy.downloadStream.mockReturnValue(of(new ReadableStream<Uint8Array>({
                pull: controller => controller.enqueue(bytes),
                cancel: () => { cancelled = true; },
            })));
            component.openPartial();
            await contentArrives();

            expect(component.content.length).toBe(PARTIAL_READ_BYTES);
            expect(cancelled, 'the rest of the body is never read').toBe(true);
        });

        it('hands the file to the downloader and closes, on Download instead', () => {
            component.downloadInstead();
            expect(dialogRef.close).toHaveBeenCalled();
            expect(downloader.download).toHaveBeenCalledWith({ storageDescriptor: large.storageDescriptor, key: 'big.log', name: 'big.log', size: TEXT_GUARD_BYTES + 1 });
            expect(s3ServiceSpy.readFile).not.toHaveBeenCalled();
        });
    });

    // Edit asked for on a file over the guard still opens on the choice, never for editing.
    it('opens the guard read-only, even when the menu asked to edit', () => {
        configureTestBed(of('x'), { ...eventAt('FULL'), size: TEXT_GUARD_BYTES + 1 });
        fixture.detectChanges();
        expect(component.isEditorReadOnly).toBe(true);
        // Nothing is read, so the window's spinner, lowered before the editor was made, stays down.
        expect(host.setLoading).not.toHaveBeenCalled();
    });

    describe('when the size is not known', () => {
        // A .gz shown decompressed: its listed size says nothing of what it expands to.
        const unsized = { ...eventAt('FULL'), key: 'app.log.gz!/app.log', size: undefined };

        it('reads no more than the guard allows, and shows a file within it in full', async () => {
            configureTestBed(of('unused'), unsized, connector => connector.readHead.mockReturnValue(of(new Blob(['small file']))));
            await contentArrives();

            expect(s3ServiceSpy.readHead).toHaveBeenCalledWith(unsized.storageDescriptor, unsized.key, TEXT_GUARD_BYTES + 1);
            expect(s3ServiceSpy.readFile).not.toHaveBeenCalled();
            expect(component.content).toBe('small file');
            expect(component.partial).toBe(false);
        });

        it('asks first when there was more, then opens the part it already read', async () => {
            const big = new Blob([new Uint8Array(TEXT_GUARD_BYTES + 1).fill(97)]);
            configureTestBed(of('unused'), unsized, connector => connector.readHead.mockReturnValue(of(big)));
            for (let i = 0; i < 100 && !component.awaitingSizeChoice; i++) {
                await new Promise(resolve => setTimeout(resolve, 5));
            }

            expect(component.awaitingSizeChoice).toBe(true);
            expect(component.content).toBeUndefined();
            expect(component.fileSize).toContain('more than');

            component.openPartial();
            await contentArrives();

            expect(component.content.length).toBe(PARTIAL_READ_BYTES);
            expect(s3ServiceSpy.readHead, 'the head already read is reused').toHaveBeenCalledTimes(1);
        });
    });

    it('opens a file at the guard as it always did', () => {
        configureTestBed(of('hello'), { ...eventAt('FULL'), size: TEXT_GUARD_BYTES });
        fixture.detectChanges();
        expect(component.awaitingSizeChoice).toBe(false);
        expect(component.content).toBe('hello');
    });

    it('cancels the read in flight when the dialog closes', () => {
        let unsubscribed = false;
        configureTestBed(new Observable<string>(() => () => { unsubscribed = true; }));
        fixture.detectChanges();
        fixture.destroy();
        expect(unsubscribed).toBe(true);
    });

    describe('content that loads as binary', () => {
        const binary = 'PK\u0003\u0004\u0000\u0000\ufffd\ufffd';

        it('locks the editor and withholds Allow edit, even when opened to edit', () => {
            configureTestBed(of(binary), { ...eventAt('FULL'), checkLoaded: true });
            fixture.detectChanges();

            expect(component.isEditorReadOnly).toBe(true);
            expect(component.editorOptions.readOnly).toBe(true);
            expect(component.canAllowEdit).toBe(false);
            expect(component.denyReason).toContain("isn't text");
            component.allowEdit();
            expect(component.isEditorReadOnly).toBe(true);
        });

        it('keeps a reason the event already gave', () => {
            configureTestBed(of(binary), { ...fileViewEvent, checkLoaded: true,
                readOnlyReason: 'Shown decompressed from a.gz' });
            fixture.detectChanges();
            expect(component.denyReason).toBe('Shown decompressed from a.gz');
            expect(component.canAllowEdit).toBe(false);
        });

        // logrotate's copytruncate leaves NULs at the head of a log, which is still a log.
        it('is not checked for a known text type, which stays editable', () => {
            configureTestBed(of('\u0000\u0000\u0000line'), eventAt('FULL'));
            fixture.detectChanges();
            expect(component.canAllowEdit).toBe(true);
            expect(component.isEditorReadOnly).toBe(false);
        });

        it('never saves it', () => {
            configureTestBed(of(binary), { ...eventAt('FULL'), checkLoaded: true });
            fixture.detectChanges();
            component.save();
            expect(s3ServiceSpy.writeFile).not.toHaveBeenCalled();
        });
    });

    it('picks the language from the type table, case-insensitively and by name', () => {
        configureTestBed(of(''), { ...fileViewEvent, key: 'APP.TS', extension: 'TS' });
        expect(component.editorOptions.language).toBe('typescript');
    });

    it('picks a language for a file known by its name alone', () => {
        configureTestBed(of(''), { ...fileViewEvent, key: 'Dockerfile', name: 'Dockerfile', extension: '' });
        expect(component.editorOptions.language).toBe('dockerfile');
    });
    /** A Monaco editor as far as the component drives it, and the global it reads keys from. */
    function fakeEditor(value = () => component.content) {
        const commands: Array<{
            keys: number;
            run: () => void;
        }> = [];
        const saveKey = { dispose: vi.fn() };
        const model = { getLanguageId: () => 'plaintext' };
        const instance = {
            onDidChangeModelContent: () => undefined,
            updateOptions: vi.fn(),
            getModel: () => model,
            getValue: value,
            addAction: (action: {
                keybindings: number[];
                run: () => void;
            }) => {
                commands.push({ keys: action.keybindings[0], run: action.run });
                return saveKey;
            },
            getAction: () => ({ run: () => Promise.resolve() }),
        };
        const monaco = {
            KeyMod: { CtrlCmd: 2048 },
            KeyCode: { KeyS: 49 },
            languages: { getLanguages: () => [{ id: 'protobuf', extensions: ['.proto'] }] },
            editor: { setModelLanguage: vi.fn(), setTheme: vi.fn() },
        };
        (window as any).monaco = monaco;
        component.onEditorInit(instance as any);
        return { instance, monaco, commands, model, saveKey };
    }

    afterEach(() => { delete (window as any).monaco; });

    describe('language', () => {
        it('sets the model to the table\'s language, uppercase or not', () => {
            configureTestBed(of('{}'), { ...fileViewEvent, key: 'CONFIG.JSON', name: 'CONFIG.JSON', extension: 'JSON' });
            const { monaco } = fakeEditor();
            expect(component.language).toBe('json');
            expect(monaco.editor.setModelLanguage).toHaveBeenCalledWith(expect.anything(), 'json');
        });

        it('asks Monaco\'s registry for a type the table does not know', () => {
            configureTestBed(of(''), { ...fileViewEvent, key: 'api.proto', name: 'api.proto', extension: 'proto' });
            expect(component.language).toBe('plaintext');
            const { monaco } = fakeEditor();
            expect(component.language).toBe('protobuf');
            expect(monaco.editor.setModelLanguage).toHaveBeenCalledWith(expect.anything(), 'protobuf');
        });

        it('hands Monaco the wrap and read-only state set before it started', () => {
            configureTestBed(of('x'.repeat(600)), { ...fileViewEvent, permission: 'FULL' });
            component.allowEdit();
            const { instance } = fakeEditor();
            expect(instance.updateOptions).toHaveBeenCalledWith({ wordWrap: 'on', readOnly: false });
        });

        it('takes a known theme, never vs-light', () => {
            configureTestBed(of(''));
            expect(['sv-light', 'sv-dark']).toContain(component.editorOptions.theme);
        });
    });

    describe('toolbar', () => {
        const button = (id: string): HTMLButtonElement => fixture.nativeElement.querySelector(`[data-testid="${id}"]`);

        it('offers Format for JSON, in either mode, under one label', () => {
            configureTestBed(of('{}'), { ...eventAt('FULL'), key: 'a.json', extension: 'json', edit: false });
            fixture.detectChanges();
            expect(button('editor-format')?.getAttribute('label')).toBe('Format');
            component['editor'] = { updateOptions: () => undefined } as any;
            component.allowEdit();
            fixture.detectChanges();
            expect(button('editor-format')?.getAttribute('label')).toBe('Format');
        });

        it('offers no Format where Monaco has no formatter', () => {
            configureTestBed(of('a: 1'), { ...fileViewEvent, key: 'a.yaml', extension: 'yaml' });
            fixture.detectChanges();
            expect(button('editor-format')).toBeNull();
            expect(button('editor-wrap')).not.toBeNull();
            expect(button('editor-copy')).not.toBeNull();
            expect(button('editor-download')).not.toBeNull();
        });

        it('shows Allow edit read-only, then Save, marked unsaved once there are changes', async () => {
            configureTestBed(of('hello'), { ...eventAt('FULL'), edit: false });
            fixture.detectChanges();
            await contentArrives();
            expect(button('editor-allow-edit')).not.toBeNull();
            expect(button('editor-save')).toBeNull();

            component['editor'] = { updateOptions: () => undefined } as any;
            button('editor-allow-edit').click();
            fixture.detectChanges();
            expect(button('editor-allow-edit')).toBeNull();
            expect(button('editor-save').disabled).toBe(true);
            expect(fixture.nativeElement.querySelector('[data-testid="editor-unsaved"]')).toBeNull();

            component.content = 'hello, edited';
            fixture.detectChanges();
            expect(button('editor-save').disabled).toBe(false);
            expect(fixture.nativeElement.querySelector('[data-testid="editor-unsaved"]').textContent).toContain('unsaved');
        });

        it('keeps what a read-only Format did when editing is allowed, as a change to save', async () => {
            configureTestBed(of('{"a":1}'), { ...eventAt('FULL'), key: 'a.json', extension: 'json', edit: false });
            fixture.detectChanges();
            await contentArrives();
            component['editor'] = { updateOptions: () => undefined } as any;
            // What Monaco's model sync hands back after formatting.
            component.content = '{\n    "a": 1\n}';

            component.allowEdit();

            expect(component.content).toBe('{\n    "a": 1\n}');
            expect(component.hasUnsavedChanges).toBe(true);
        });

        it('downloads without closing the window', () => {
            configureTestBed(of('hello'));
            fixture.detectChanges();
            button('editor-download').click();
            expect(downloader.download).toHaveBeenCalledTimes(1);
            expect(downloader.download).toHaveBeenCalledWith(expect.objectContaining({ key: 'readme.txt' }));
            expect(dialogRef.close).not.toHaveBeenCalled();
        });

        it('says so over an empty file', async () => {
            configureTestBed(of(''), { ...fileViewEvent, size: 0 });
            fixture.detectChanges();
            await contentArrives();
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('[data-testid="editor-empty"]').textContent).toContain('This file is empty');
        });
    });

    describe('wrap', () => {
        it('is on for Markdown and off for short JSON', async () => {
            configureTestBed(of('# Title'), { ...fileViewEvent, key: 'README.md', extension: 'md' });
            fixture.detectChanges();
            await contentArrives();
            expect(component.wrap).toBe(true);
            expect(component.editorOptions.wordWrap).toBe('on');

            TestBed.resetTestingModule();
            configureTestBed(of('{"a":1}'), { ...fileViewEvent, key: 'a.json', extension: 'json' });
            fixture.detectChanges();
            await contentArrives();
            expect(component.wrap).toBe(false);
        });

        it('is on for a file with a very long line', async () => {
            configureTestBed(of(`{"a":"${'x'.repeat(600)}"}`), { ...fileViewEvent, key: 'events.min.json', extension: 'json' });
            fixture.detectChanges();
            await contentArrives();
            expect(component.wrap).toBe(true);
        });

        it('remembers the user\'s choice per language', async () => {
            configureTestBed(of('{"a":1}'), { ...fileViewEvent, key: 'a.json', extension: 'json' });
            fixture.detectChanges();
            await contentArrives();
            component.toggleWrap();
            await new Promise(resolve => setTimeout(resolve));
            expect(preferences.store.get('text_editor_wrap')).toEqual({ json: true });

            const kept = preferences;
            TestBed.resetTestingModule();
            preferences = kept;
            configureTestBed(of('{"b":2}'), { ...fileViewEvent, key: 'b.json', extension: 'json' });
            fixture.detectChanges();
            await contentArrives();
            await new Promise(resolve => setTimeout(resolve));
            expect(component.wrap).toBe(true);
        });
    });

    it('applies the wrap choice kept for a language only Monaco\'s registry knows', async () => {
        preferences = new FakeKeyValueStorage();
        preferences.store.set('text_editor_wrap', { protobuf: true });
        configureTestBed(of('syntax = "proto3";'), { ...fileViewEvent, key: 'api.proto', name: 'api.proto', extension: 'proto' });
        fixture.detectChanges();
        await contentArrives();
        await new Promise(resolve => setTimeout(resolve));
        expect(component.wrap, 'plain text has no choice').toBe(false);

        fakeEditor();
        await new Promise(resolve => setTimeout(resolve));

        expect(component.language).toBe('protobuf');
        expect(component.wrap).toBe(true);
    });

    describe('Ctrl/Cmd+S', () => {
        it('saves changes', async () => {
            configureTestBed(of('hello'), eventAt('FULL'));
            fixture.detectChanges();
            await contentArrives();
            s3ServiceSpy.writeFile.mockReturnValue(of(undefined));
            const { commands } = fakeEditor();
            component.content = 'hello, edited';

            const save = commands.find(c => c.keys === (2048 | 49));
            expect(save, 'bound').toBeDefined();
            save.run();

            expect(s3ServiceSpy.writeFile).toHaveBeenCalledTimes(1);

            expect(s3ServiceSpy.writeFile).toHaveBeenCalledWith(expect.anything(), 'a.txt', expect.any(Blob), 'txt', undefined);
            expect(await (vi.mocked(s3ServiceSpy.writeFile).mock.lastCall[2] as Blob).text()).toBe('hello, edited');
        });

        it('is bound to this editor alone, and dropped with it', async () => {
            configureTestBed(of('hello'), eventAt('FULL'));
            fixture.detectChanges();
            await contentArrives();
            const { saveKey } = fakeEditor();

            fixture.destroy();

            expect(saveKey.dispose).toHaveBeenCalled();
        });

        it('writes nothing with no changes, or read-only', async () => {
            configureTestBed(of('hello'), { ...eventAt('READ') });
            fixture.detectChanges();
            await contentArrives();
            const { commands } = fakeEditor();
            component.content = 'hello, edited';
            commands[0].run();
            expect(s3ServiceSpy.writeFile).not.toHaveBeenCalled();
        });
    });

    it('tells the listing the saved row, with the size and time it was written at', async () => {
        const row = { id: 'docs/a.txt', parentId: 'docs/', name: 'a.txt', displayPath: 'docs/a.txt',
            isFolder: false, extension: 'txt', size: 5, lastModified: '2026-01-01T00:00:00Z' };
        configureTestBed(of('hello'), { ...eventAt('FULL'), key: 'docs/a.txt', parentId: 'docs/', item: row });
        fixture.detectChanges();
        await contentArrives();
        s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'docs/a.txt', bucket: 'b1', size: 13,
            lastModified: '2026-11-20T10:00:00Z' } as any));
        const seen: ExplorerChange[] = [];
        TestBed.inject(TextEditorChanges).changes$.subscribe(change => seen.push(change));
        component.content = 'hello, edited';

        component.save();

        expect(seen.length).toBe(1);
        expect(seen[0].entry?.row).toEqual({ ...row, size: 13, lastModified: '2026-11-20T10:00:00Z' });
    });

    it('tells the listing the size it sent where the write reports none', async () => {
        const row = { id: 'docs/a.txt', parentId: 'docs/', name: 'a.txt', displayPath: 'docs/a.txt',
            isFolder: false, extension: 'txt', size: 5 };
        configureTestBed(of('hello'), { ...eventAt('FULL'), key: 'docs/a.txt', parentId: 'docs/', item: row });
        fixture.detectChanges();
        await contentArrives();
        s3ServiceSpy.writeFile.mockReturnValue(of(undefined));
        const seen: ExplorerChange[] = [];
        TestBed.inject(TextEditorChanges).changes$.subscribe(change => seen.push(change));
        component.content = 'hello, edited';

        component.save();

        expect(seen[0].entry?.row.size).toBe('hello, edited'.length);
    });

    it('tells the listing a save changed the file', async () => {
        configureTestBed(of('hello'), { ...eventAt('FULL'), key: 'docs/a.txt', parentId: 'docs/' });
        fixture.detectChanges();
        await contentArrives();
        s3ServiceSpy.writeFile.mockReturnValue(of(undefined));
        const seen: ExplorerChange[] = [];
        TestBed.inject(TextEditorChanges).changes$.subscribe(change => seen.push(change));
        component.content = 'hello, edited';

        component.save();

        expect(seen).toEqual([expect.objectContaining({ parentId: 'docs/', entryIsFolder: false })]);
    });

    it('holds a page unload while there are unsaved changes', async () => {
        configureTestBed(of('hello'), eventAt('FULL'));
        fixture.detectChanges();
        await contentArrives();
        // Called directly: Karma reads a beforeunload on its window as a test reloading the page.
        const quiet = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
        component.onBeforeUnload(quiet);
        expect(quiet.defaultPrevented).toBe(false);

        component.content = 'hello, edited';
        const held = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
        component.onBeforeUnload(held);
        expect(held.defaultPrevented).toBe(true);

        // Electron would cancel the unload without asking: the window would not close.
        const target = environment.target;
        environment.target = 'desktop';
        try {
            const desktop = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
            component.onBeforeUnload(desktop);
            expect(desktop.defaultPrevented).toBe(false);
        }
        finally {
            environment.target = target;
        }
    });

    describe('the discard prompt', () => {
        let confirmation: any;

        async function withChanges(): Promise<void> {
            configureTestBed(of('hello'), { ...eventAt('FULL'), name: 'package.json' });
            fixture.detectChanges();
            await contentArrives();
            component.content = 'hello, edited';
            vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm').mockImplementation((c: any) => {
                confirmation = c;
                return null as any;
            });
        }

        it('names the file and focuses Keep editing', async () => {
            await withChanges();
            void component.canLeave();

            expect(confirmation.header).toBe('Discard changes to package.json?');
            expect(confirmation.defaultFocus).toBe('accept');
            fixture.detectChanges();
        });

        it('stays on Keep editing, and on Esc', async () => {
            await withChanges();
            let leave = component.canLeave();
            component.answer('keep');
            expect(await leave).toBe(false);

            leave = component.canLeave();
            confirmation.reject();
            expect(await leave).toBe(false);
        });

        it('leaves on Discard', async () => {
            await withChanges();
            const leave = component.canLeave();
            component.answer('discard');
            expect(await leave).toBe(true);
            expect(s3ServiceSpy.writeFile).not.toHaveBeenCalled();
        });

        it('saves, then leaves, on Save', async () => {
            await withChanges();
            s3ServiceSpy.writeFile.mockReturnValue(of(undefined));
            const leave = component.canLeave();
            component.answer('save');
            expect(await leave).toBe(true);
            expect(s3ServiceSpy.writeFile).toHaveBeenCalledTimes(1);
        });

        it('stays when more was typed while the save was in flight', async () => {
            await withChanges();
            const write = new Subject<any>();
            s3ServiceSpy.writeFile.mockReturnValue(write);
            const leave = component.canLeave();
            component.answer('save');
            await new Promise(resolve => setTimeout(resolve));
            expect(s3ServiceSpy.writeFile, 'the write started').toHaveBeenCalledTimes(1);
            component.content = 'hello, edited, and more';
            write.next({});

            expect(await leave).toBe(false);
            expect(component.hasUnsavedChanges).toBe(true);
        });

        it('stays when the save fails', async () => {
            await withChanges();
            s3ServiceSpy.writeFile.mockReturnValue(throwError(() => new Error('boom')));
            const leave = component.canLeave();
            component.answer('save');
            expect(await leave).toBe(false);
        });

        it('is what Reload asks with unsaved changes', async () => {
            await withChanges();
            s3ServiceSpy.readFile.mockClear();
            component.reload();
            expect(confirmation.header).toBe('Discard changes to package.json?');
            expect(s3ServiceSpy.readFile).not.toHaveBeenCalled();

            component.answer('discard');
            await Promise.resolve();
            expect(s3ServiceSpy.readFile).toHaveBeenCalledTimes(1);
        });
    });

    // The editor could write `undefined` over a file, recreate a deleted one, change the
    // bytes of a file it never decoded properly, stay stuck after a failed save, report changes
    // nobody made, and overwrite a colleague's save without a word.
    describe('saving safely', () => {
        const editable = eventAt('FULL');
        const bytesOf = async (body: Blob) => Array.from(new Uint8Array(await body.arrayBuffer()));
        const written = () => vi.mocked(s3ServiceSpy.writeFile).mock.lastCall;
        let toast: MockedObject<MessageService>;

        function open(read: Observable<string | StoredFile>, event: any = editable) {
            configureTestBed(read, event);
            toast = TestBed.inject(MessageService) as MockedObject<MessageService>;
            fixture.detectChanges();
        }

        describe('a save', () => {
            it('lowers the spinner and says Saved when it goes through', () => {
                open(of({ bytes: new TextEncoder().encode('hello'), etag: '"v1"' }));
                s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'a.txt', etag: '"v2"' } as any));
                component.content = 'hello, edited';

                component.save();
                fixture.detectChanges();

                expect(component.isContentSavingNow).toBe(false);
                expect(vi.mocked(host.setLoading).mock.lastCall).toEqual([false]);
                expect(component.saved).toBe(true);
                expect(fixture.nativeElement.querySelector('[data-testid="editor-saved"]').textContent).toBe('Saved');
                expect(component.hasUnsavedChanges).toBe(false);
            });

            it('does not call text typed while the write was under way saved', () => {
                open(of('hello'));
                const writing = new Subject<any>();
                s3ServiceSpy.writeFile.mockReturnValue(writing);
                component.content = 'hello, edited';
                component.save();

                component.content = 'hello, edited again';
                writing.next({ key: 'a.txt' });
                writing.complete();

                expect(component.saved).toBe(false);
                expect(component.hasUnsavedChanges).toBe(true);
            });

            it('lowers the spinner when it fails, keeps the edits and says why', () => {
                open(of('hello'));
                s3ServiceSpy.writeFile.mockReturnValue(throwError(() => new Error('boom')));
                component.content = 'hello, edited';

                component.save();

                expect(component.isContentSavingNow).toBe(false);
                expect(vi.mocked(host.setLoading).mock.lastCall).toEqual([false]);
                expect(component.saved).toBe(false);
                expect(component.content).toBe('hello, edited');
                expect(component.hasUnsavedChanges).toBe(true);
                expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Save file failed: boom' }));
            });

            it('can be sent again after a failure', () => {
                open(of('hello'));
                s3ServiceSpy.writeFile.mockReturnValue(throwError(() => new Error('boom')));
                component.save();
                s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'a.txt' } as any));

                component.save();

                expect(s3ServiceSpy.writeFile).toHaveBeenCalledTimes(2);
                expect(component.saved).toBe(true);
            });
        });

        describe('a read that fails', () => {
            it('never offers Allow edit or Save, and saves nothing', () => {
                open(throwError(() => ({ status: 500, message: 'Internal error' })));

                expect(component.loadFailed).toBe('Failed to load content: Internal error');
                expect(component.canAllowEdit).toBe(false);
                expect(component.isEditorReadOnly).toBe(true);
                component.allowEdit();
                component.save();
                expect(component.isEditorReadOnly).toBe(true);
                expect(s3ServiceSpy.writeFile).not.toHaveBeenCalled();
            });

            it('says a file that is gone no longer exists, rather than opening it empty', () => {
                open(throwError(() => ({ status: 404, message: 'Not Found' })));

                expect(host.fail).toHaveBeenCalledTimes(1);

                expect(host.fail).toHaveBeenCalledWith('This file no longer exists');
                expect(component.content).toBeUndefined();
                component.save();
                expect(s3ServiceSpy.writeFile).not.toHaveBeenCalled();
            });

            it('reads an SDK NoSuchKey as gone too', () => {
                open(throwError(() => ({ name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } })));
                expect(host.fail).toHaveBeenCalledTimes(1);
                expect(host.fail).toHaveBeenCalledWith('This file no longer exists');
            });

            // On a reload the file on screen stays, under the reason, and nothing can save it
            // over a file that may be gone.
            it('keeps what is on screen on a failed reload, read-only, with the reason inline', () => {
                open(of('hello'));
                component['editor'] = { updateOptions: vi.fn() } as any;
                s3ServiceSpy.readFile.mockReturnValue(throwError(() => ({ status: 404 })));

                component.reload();
                fixture.detectChanges();

                expect(host.fail).not.toHaveBeenCalled();
                expect(vi.mocked(host.setLoading).mock.lastCall).toEqual([false]);
                expect(component.content).toBe('hello');
                expect(component.isEditorReadOnly).toBe(true);
                expect(component.canAllowEdit).toBe(false);
                expect(fixture.nativeElement.querySelector('[data-testid="editor-load-failed"]').textContent)
                    .toContain('This file no longer exists');
                expect(fixture.nativeElement.querySelector('button[label="Save"]')).toBeNull();
            });

            it('offers editing again once a reload succeeds', () => {
                open(of('hello'));
                component['editor'] = { updateOptions: vi.fn() } as any;
                s3ServiceSpy.readFile.mockReturnValue(throwError(() => ({ status: 500 })));
                component.reload();
                s3ServiceSpy.readFile.mockReturnValue(asFile(of('hello again')));

                component.reload();

                expect(component.loadFailed).toBeNull();
                expect(component.canAllowEdit).toBe(true);
            });
        });

        describe('unsaved changes', () => {
            /** The wrapper's setValue lands in a setTimeout after the read, as a flush; Monaco
             *  holds CRLF files with its own line endings. */
            function monaco(value: string) {
                let listener: (e: any) => void;
                const fake = {
                    updateOptions: vi.fn(),
                    getValue: () => value,
                    onDidChangeModelContent: (l: (e: any) => void) => { listener = l; },
                };
                component.onEditorInit(fake as any);
                return {
                    flush: () => { component.content = value; listener({ isFlush: true }); },
                    type: (text: string) => { value = text; component.content = text; listener({ isFlush: false }); },
                };
            }

            it('asks nothing on leaving or reloading a file opened to edit and left untouched', async () => {
                open(of('a\r\nb\n'));
                const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm').mockImplementation(() => undefined);
                monaco('a\r\nb\r\n').flush();

                expect(await component.canLeave()).toBe(true);
                component.reload();
                expect(confirm).not.toHaveBeenCalled();
            });

            // Monaco loaded after the read: the wrapper set its value with no listener there, so no
            // flush comes, and the baseline is taken from Monaco when it starts.
            it('asks nothing when the read finished before Monaco started', async () => {
                open(of('a\rb\n'));
                const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm').mockImplementation(() => undefined);
                // A keystroke and its undo: the text is Monaco's again, unchanged.
                monaco('a\nb\n').type('a\nb\n');

                expect(await component.canLeave()).toBe(true);
                expect(confirm).not.toHaveBeenCalled();
            });

            it('still asks once something was typed', async () => {
                open(of('hello'));
                const editor = monaco('hello');
                editor.flush();
                editor.type('hello!');
                const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm').mockImplementation((c: any) => { c.reject(); return null as any; });

                expect(await component.canLeave()).toBe(false);
                expect(confirm).toHaveBeenCalledTimes(1);
            });

            it('clears Saved as soon as something is typed', () => {
                open(of('hello'));
                const editor = monaco('hello');
                s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'a.txt' } as any));
                component.save();
                expect(component.saved).toBe(true);

                editor.type('hello!');

                expect(component.saved).toBe(false);
            });
        });

        describe('encodings', () => {
            // "café ü €" in Windows-1252 / Latin-1: not one of those three is valid UTF-8.
            const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xE9, 0x20, 0xFC, 0x20, 0x80]);

            it('shows a Latin-1 file as it is and writes it back without changing a byte', async () => {
                open(of({ bytes: latin1 }));
                s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'a.txt' } as any));
                fixture.detectChanges();

                expect(component.content).toBe('café ü €');
                expect(fixture.nativeElement.querySelector('[data-testid="editor-encoding"]').textContent).toBe('Windows-1252');

                component.save();
                expect(await bytesOf(written()[2])).toEqual(Array.from(latin1));
            });

            it('saves an edit to it in Windows-1252 too', async () => {
                open(of({ bytes: latin1 }));
                s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'a.txt' } as any));
                component.content = 'café ü € !';

                component.save();

                expect(await bytesOf(written()[2])).toEqual([...Array.from(latin1), 0x20, 0x21]);
            });

            it('refuses a character the encoding cannot hold, and writes nothing', () => {
                open(of({ bytes: latin1 }));
                component.content = 'café 日本';

                component.save();

                expect(s3ServiceSpy.writeFile).not.toHaveBeenCalled();
                expect(component.isContentSavingNow).toBe(false);
                expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({
                    summary: "Save file failed: “日” can't be saved in Windows-1252"
                }));
            });

            it('keeps a BOM', async () => {
                const bytes = new Uint8Array([0xEF, 0xBB, 0xBF, 0x68, 0x69]);
                open(of({ bytes }));
                s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'a.txt' } as any));

                expect(component.content).toBe('hi');
                expect(component.encodingName).toBe('UTF-8 with BOM');
                component.save();
                expect(await bytesOf(written()[2])).toEqual(Array.from(bytes));
            });

            it('writes UTF-16 back as UTF-16', async () => {
                const bytes = new Uint8Array([0xFF, 0xFE, 0x68, 0x00, 0x69, 0x00]);
                open(of({ bytes }));
                s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'a.txt' } as any));

                expect(component.content).toBe('hi');
                component.save();
                expect(await bytesOf(written()[2])).toEqual(Array.from(bytes));
            });

            // Windows-1252 decodes every byte, so the binary test runs on the bytes, not the text.
            it('still locks a file that is mostly not UTF-8 when its type was unknown', () => {
                const bytes = new Uint8Array(400).map((_, i) => 0x80 + (i % 0x7f));
                open(of({ bytes }), { ...editable, checkLoaded: true });

                expect(component.isEditorReadOnly).toBe(true);
                expect(component.canAllowEdit).toBe(false);
            });

            it('opens read-only, and says why, a file whose bytes do not decode', () => {
                // A UTF-16 BOM over an odd number of bytes.
                open(of({ bytes: new Uint8Array([0xFF, 0xFE, 0x68, 0x00, 0x69]) }));
                fixture.detectChanges();

                expect(component.isEditorReadOnly).toBe(true);
                expect(component.canAllowEdit).toBe(false);
                expect(fixture.nativeElement.querySelector('[data-testid="editor-readonly-banner"]').textContent)
                    .toContain("isn't valid UTF-16 LE text");
            });
        });

        describe('someone else saving first', () => {
            it('saves only over the revision it read', () => {
                open(of({ bytes: new TextEncoder().encode('hello'), etag: '"v1"' }));
                s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'a.txt', etag: '"v2"' } as any));

                component.save();
                expect(written()[4]).toBe('"v1"');
                // The next save is over the revision this one made.
                component.save();
                expect(written()[4]).toBe('"v2"');
            });

            it('offers Reload or Overwrite on a 412, and keeps the edits', () => {
                open(of({ bytes: new TextEncoder().encode('hello'), etag: '"v1"' }));
                s3ServiceSpy.writeFile.mockReturnValue(throwError(() => new WriteConflict()));
                component.content = 'mine';

                component.save();
                fixture.detectChanges();

                expect(component.conflict).toBe(true);
                expect(component.isContentSavingNow).toBe(false);
                expect(vi.mocked(host.setLoading).mock.lastCall).toEqual([false]);
                expect(component.content).toBe('mine');
                expect(toast.add).not.toHaveBeenCalled();
                const banner = fixture.nativeElement.querySelector('[data-testid="editor-conflict"]');
                expect(banner.querySelector('[data-testid="editor-conflict-reload"]')).not.toBeNull();
                expect(banner.querySelector('[data-testid="editor-conflict-overwrite"]')).not.toBeNull();
            });

            it('overwrites without the condition when asked to', () => {
                open(of({ bytes: new TextEncoder().encode('hello'), etag: '"v1"' }));
                s3ServiceSpy.writeFile.mockReturnValue(throwError(() => new WriteConflict()));
                component.save();
                s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'a.txt', etag: '"v3"' } as any));

                component.overwrite();

                expect(written()[4]).toBeUndefined();
                expect(component.conflict).toBe(false);
                expect(component.saved).toBe(true);
            });

            it('reads their revision on Reload', () => {
                open(of({ bytes: new TextEncoder().encode('hello'), etag: '"v1"' }));
                s3ServiceSpy.writeFile.mockReturnValue(throwError(() => new WriteConflict()));
                component.content = 'mine';
                component.save();
                s3ServiceSpy.readFile.mockReturnValue(of({ bytes: new TextEncoder().encode('theirs'), etag: '"v2"' }));

                component.reloadTheirs();

                expect(component.conflict).toBe(false);
                expect(component.content).toBe('theirs');
                s3ServiceSpy.writeFile.mockReturnValue(of({ key: 'a.txt' } as any));
                component.save();
                expect(written()[4]).toBe('"v2"');
            });
        });
    });

    describe('XML', () => {
        const xmlEvent = { ...fileViewEvent, key: 'pom.xml', name: 'pom.xml', extension: 'xml', permission: 'FULL' };
        const source = '<project><name>sv</name><deps><dep id="a"/></deps></project>';
        const pretty = '<project>\n    <name>sv</name>\n    <deps>\n        <dep id="a"/>\n    </deps>\n</project>\n';

        it('opens Formatted, read-only, with the raw editor hidden', () => {
            configureTestBed(of(source), xmlEvent);
            fixture.detectChanges();
            expect(component.formatting).toBe(true);
            expect(component.formattedText).toBe(pretty);
            const el: HTMLElement = fixture.nativeElement;
            const editors = el.querySelectorAll('ngx-monaco-editor');
            expect(editors.length).toBe(2);
            expect(editors[0].classList).toContain('hidden-editor');
            expect(editors[1].classList).not.toContain('hidden-editor');
            expect(el.querySelector('[data-testid="editor-mode-formatted"]').getAttribute('aria-pressed')).toBe('true');
            expect(el.querySelector('[data-testid="editor-format"]')).toBeNull();
            expect(component.content).toBe(source);
            expect(component.hasUnsavedChanges).toBe(false);
        });

        it('switches to Raw and back, showing the file exactly as stored in Raw', () => {
            configureTestBed(of(source), xmlEvent);
            fixture.detectChanges();
            fixture.nativeElement.querySelector('[data-testid="editor-mode-raw"]').click();
            fixture.detectChanges();
            expect(component.formatting).toBe(false);
            const editors = fixture.nativeElement.querySelectorAll('ngx-monaco-editor');
            expect(editors[0].classList).not.toContain('hidden-editor');
            expect(editors[1].classList).toContain('hidden-editor');
            expect(fixture.nativeElement.querySelector('[data-testid="editor-mode-raw"]').getAttribute('aria-pressed')).toBe('true');

            fixture.nativeElement.querySelector('[data-testid="editor-mode-formatted"]').click();
            fixture.detectChanges();
            expect(component.formatting).toBe(true);
        });

        it('opens Raw when the user asked to edit, and formats unsaved edits on the switch', () => {
            configureTestBed(of(source), { ...xmlEvent, edit: true });
            fixture.detectChanges();
            expect(component.mode).toBe('source');
            component.content = '<a><b/></a>';
            component.showFormatted();
            expect(component.formattedText).toBe('<a>\n    <b/>\n</a>\n');
            expect(component.hasUnsavedChanges).toBe(true);
        });

        it('shows a file that is not well-formed raw, saying why', () => {
            configureTestBed(of('<a><b></a>'), xmlEvent);
            fixture.detectChanges();
            expect(component.formatting).toBe(false);
            expect(fixture.nativeElement.querySelector('[data-testid="editor-format-failed"]').textContent)
                .toContain("isn't well-formed XML");
        });

        it('moves to Raw when the reader allows editing', () => {
            configureTestBed(of(source), xmlEvent);
            fixture.detectChanges();
            component['editor'] = { updateOptions: () => undefined, focus: () => undefined } as any;
            component.allowEdit();
            expect(component.isEditorReadOnly).toBe(false);
            expect(component.mode).toBe('source');
        });

        it('copies the formatted text while it shows', async () => {
            configureTestBed(of(source), xmlEvent);
            fixture.detectChanges();
            const write = vi.spyOn(navigator.clipboard, 'writeText').mockReturnValue(Promise.resolve());
            component.copy();
            expect(write).toHaveBeenCalledWith(pretty);
        });

        it('copies nothing, rather than "undefined", while the file is still loading', () => {
            configureTestBed(NEVER, xmlEvent);
            const write = vi.spyOn(navigator.clipboard, 'writeText').mockReturnValue(Promise.resolve());
            component.copy();
            expect(write).toHaveBeenCalledWith('');
        });

        it('says in the banner, not a toast, why Format cannot format XML that does not parse', () => {
            configureTestBed(of('<a>\n<b>\n</a>'), { ...xmlEvent, edit: true });
            fixture.detectChanges();
            const run = vi.fn().mockReturnValue(Promise.resolve());
            component['editor'] = { getValue: () => component.content, getAction: () => ({ run }), updateOptions: () => undefined, getModel: () => null } as any;
            const warn = vi.spyOn(TestBed.inject(AppMessagesService), 'showWarn').mockImplementation(() => undefined);
            component.beautify();
            fixture.detectChanges();
            expect(warn).not.toHaveBeenCalled();
            expect(run).not.toHaveBeenCalled();
            const el: HTMLElement = fixture.nativeElement;
            expect(el.querySelector('[data-testid="editor-format-failed"]').textContent).toContain("isn't well-formed XML");
            expect(el.querySelector('[data-testid="editor-format-failed-line"]')).not.toBeNull();
            expect(component.formatFailure.line).toBe(3);

            component.content = '<a/>';
            component.beautify();
            expect(run).toHaveBeenCalled();
        });

        it('holds Formatted and Format back until the broken text is edited', () => {
            configureTestBed(of('<a><b></a>'), xmlEvent);
            fixture.detectChanges();
            let changed: (event: {
                isFlush: boolean;
            }) => void;
            const editor = {
                onDidChangeModelContent: (listener: typeof changed) => { changed = listener; },
                updateOptions: () => undefined,
                getModel: () => null,
                focus: () => undefined,
                getValue: () => component.content,
                addAction: () => ({ dispose: () => undefined }),
            };
            component.onEditorInit(editor as any);
            const el: HTMLElement = fixture.nativeElement;
            const formattedButton = () => el.querySelector<HTMLButtonElement>('[data-testid="editor-mode-formatted"]');
            expect(component.formatBlocked).toBe(true);
            expect(formattedButton().disabled).toBe(true);
            expect(el.querySelector<HTMLButtonElement>('[data-testid="editor-format"]').disabled).toBe(true);

            fixture.nativeElement.querySelector('[data-testid="editor-mode-raw"]').click();
            fixture.detectChanges();
            expect(el.querySelector('[data-testid="editor-format-failed"]'), 'Raw keeps the reason').not.toBeNull();

            component.content = '<a><b/></a>';
            changed({ isFlush: false });
            fixture.detectChanges();
            expect(component.formatBlocked).toBe(false);
            expect(formattedButton().disabled).toBe(false);
            expect(el.querySelector('[data-testid="editor-format-failed"]')).toBeNull();
        });

        it('keeps Formatted back for a file read in part', () => {
            configureTestBed(of(source), xmlEvent);
            component.partial = true;
            expect(component.formatBlocked).toBe(true);
        });

        it('wraps the Formatted view by its own lines, and the user\'s Wrap holds in both', () => {
            const long = `<a><b>${'x'.repeat(600)}</b><c/></a>`;
            configureTestBed(of(`<r>${'<i/>'.repeat(150)}</r>`), xmlEvent);
            fixture.detectChanges();
            expect(component.formatting).toBe(true);
            expect(component.wrap, 'formatted lines are short').toBe(false);
            component.showSource();
            expect(component.wrap, 'the raw file is one long line').toBe(true);

            component.content = long;
            component.showFormatted();
            expect(component.wrap, 'a long text line stays long').toBe(true);
            component.toggleWrap();
            expect(component.wrap).toBe(false);
            component.showSource();
            expect(component.wrap).toBe(false);
        });

        it('indents the Formatted view by two spaces on a phone', () => {
            configureTestBed(of(source), xmlEvent);
            (component as any).phone = true;
            component.showFormatted();
            expect(component.formattedText).toBe('<project>\n  <name>sv</name>\n  <deps>\n    <dep id="a"/>\n  </deps>\n</project>\n');
        });

        it('offers no switch for a file that is not XML', () => {
            configureTestBed(of('hello'));
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('[data-testid="editor-mode-formatted"]')).toBeNull();
            expect(fixture.nativeElement.querySelectorAll('ngx-monaco-editor').length).toBe(1);
        });
    });

    describe('Markdown', () => {
        const markdownEvent = { ...fileViewEvent, key: 'README.md', name: 'README.md', extension: 'md', permission: 'FULL' };

        it('opens in Preview, with Format and Wrap left to Source', () => {
            configureTestBed(of('# Title'), markdownEvent);
            fixture.detectChanges();
            expect(component.previewing).toBe(true);
            const el: HTMLElement = fixture.nativeElement;
            expect(el.querySelector('app-markdown-preview')).not.toBeNull();
            expect(el.querySelector('ngx-monaco-editor').classList).toContain('hidden-editor');
            expect(el.querySelector('[data-testid="editor-wrap"]')).toBeNull();
            expect(el.querySelector('[data-testid="editor-mode-preview"]').getAttribute('aria-pressed')).toBe('true');
        });

        it('opens in Source when the user asked to edit', () => {
            configureTestBed(of('# Title'), { ...markdownEvent, edit: true });
            fixture.detectChanges();
            expect(component.mode).toBe('source');
            expect(component.isEditorReadOnly).toBe(false);
        });

        it('offers no switch for a file that is not Markdown', () => {
            configureTestBed(of('hello'));
            fixture.detectChanges();
            expect(component.previewing).toBe(false);
            expect(fixture.nativeElement.querySelector('[data-testid="editor-mode-source"]')).toBeNull();
        });

        it('keeps unsaved edits across the switch, and shows them in Preview', () => {
            configureTestBed(of('# Title'), { ...markdownEvent, edit: true });
            fixture.detectChanges();
            component.content = '# Changed';
            component.showPreview();
            fixture.detectChanges();
            expect(component.hasUnsavedChanges).toBe(true);
            expect(fixture.debugElement.nativeElement.querySelector('app-markdown-preview')).not.toBeNull();
            const preview = fixture.debugElement.query(el => el.name === 'app-markdown-preview');
            expect(preview.properties['text'] ?? preview.componentInstance?.text).toBe('# Changed');
        });

        it('moves to Source when the reader allows editing', fakeAsync(() => {
            configureTestBed(of('# Title'), markdownEvent);
            fixture.detectChanges();
            const focus = vi.fn();
            component['editor'] = { updateOptions: () => undefined, focus } as any;
            component.allowEdit();
            tick();
            expect(component.isEditorReadOnly).toBe(false);
            expect(component.mode).toBe('source');
            expect(focus).toHaveBeenCalled();
        }));

        it('saves on the Ctrl+S the window hands it in Preview, taking the key', () => {
            configureTestBed(of('# Title'), { ...markdownEvent, edit: true });
            s3ServiceSpy.writeFile.mockReturnValue(of({ etag: '"v2"' } as any));
            fixture.detectChanges();
            component.content = '# Changed';
            component.showPreview();
            expect(component.onSaveKey()).toBe(true);
            expect(s3ServiceSpy.writeFile).toHaveBeenCalledTimes(1);
        });

        it('leaves Ctrl+S to Monaco in Source', () => {
            configureTestBed(of('# Title'), { ...markdownEvent, edit: true });
            s3ServiceSpy.writeFile.mockReturnValue(of({ etag: '"v2"' } as any));
            fixture.detectChanges();
            component.content = '# Changed';
            expect(component.onSaveKey()).toBe(false);
            expect(s3ServiceSpy.writeFile).not.toHaveBeenCalled();
        });

        it('hands the preview the text as Preview is shown, not as Source is typed in', () => {
            configureTestBed(of('# Title'), markdownEvent);
            fixture.detectChanges();
            expect(component.previewText).toBe('# Title');
            component.showSource();
            component.content = '# Typing';
            expect(component.previewText).toBe('# Title');
            component.showPreview();
            expect(component.previewText).toBe('# Typing');
        });

        it('shows the source with the reason when rendering fails; Preview retries unchanged text, renders changed text afresh', () => {
            configureTestBed(of('*a *a'), markdownEvent);
            fixture.detectChanges();
            const render = vi.fn().mockReturnValue(Promise.resolve());
            component['preview'] = { render, restoreScroll: () => undefined, scrollTop: 0 } as any;
            const failed = 'This file took too long to render, so it is shown as source.';
            component.previewFailed(failed);
            fixture.detectChanges();
            expect(component.mode).toBe('source');
            expect(fixture.nativeElement.querySelector('[data-testid="editor-preview-failed"]').textContent).toContain('took too long');

            component.showPreview();
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('[data-testid="editor-preview-failed"]')).toBeNull();
            expect(component.previewing).toBe(true);
            expect(render).toHaveBeenCalledTimes(1);

            // Changed text reaches the preview as an input; a direct retry would render the old text first.
            component.previewFailed(failed);
            component.content = '# Fixed';
            component.showPreview();
            expect(render).toHaveBeenCalledTimes(1);
            expect(component.previewText).toBe('# Fixed');
        });

        it('allows editing before Monaco is up, which then starts editable', () => {
            configureTestBed(of('# Title'), markdownEvent);
            fixture.detectChanges();
            component['editor'] = undefined;
            expect(() => component.allowEdit()).not.toThrow();
            expect(component.isEditorReadOnly).toBe(false);
            expect(component.editorOptions.readOnly).toBe(false);
        });

        it('hands Back where the preview was scrolled, and takes it back', () => {
            configureTestBed(of('# Title'), markdownEvent);
            fixture.detectChanges();
            component['preview'] = { scrollTop: 240 } as any;
            expect(component.viewState()).toBe(240);
            component.restoreViewState(120);
            expect(component.previewScroll).toBe(120);
            component.restoreViewState('nonsense');
            expect(component.previewScroll).toBe(0);
        });
    });
    describe('CSV and TSV', () => {
        const csvEvent = { ...fileViewEvent, key: 'data.csv', name: 'data.csv', extension: 'csv', size: 12, permission: 'FULL' };
        const tableText = () => fixture.debugElement.query(el => el.name === 'app-csv-table').properties['text'];

        it('opens as a table, with Wrap left to Text', () => {
            configureTestBed(of('a,b\n1,2'), csvEvent);
            fixture.detectChanges();
            const el: HTMLElement = fixture.nativeElement;
            expect(component.mode).toBe('table');
            expect(tableText()).toBe('a,b\n1,2');
            expect(el.querySelector('ngx-monaco-editor').classList).toContain('hidden-editor');
            expect(el.querySelector('[data-testid="editor-wrap"]')).toBeNull();
            expect(el.querySelector('[data-testid="editor-mode-table"]').getAttribute('aria-pressed')).toBe('true');
        });

        it('switches to the text and back, showing unsaved edits in the table', () => {
            configureTestBed(of('a,b'), { ...csvEvent, edit: true });
            fixture.detectChanges();
            expect(component.mode).toBe('source');
            component.content = 'a,b,c';
            fixture.nativeElement.querySelector('[data-testid="editor-mode-table"]').click();
            fixture.detectChanges();
            expect(tableText()).toBe('a,b,c');
            expect(component.hasUnsavedChanges).toBe(true);
            fixture.nativeElement.querySelector('[data-testid="editor-mode-text"]').click();
            fixture.detectChanges();
            expect(component.sourceShown).toBe(true);
            expect(fixture.nativeElement.querySelector('app-csv-table').classList).toContain('hidden-table');
        });

        it('edits in the text: Allow edit leaves the table', () => {
            configureTestBed(of('a,b'), csvEvent);
            fixture.detectChanges();
            component.allowEdit();
            expect(component.sourceShown).toBe(true);
            expect(component.isEditorReadOnly).toBe(false);
        });

        it('knows a TSV by its name when the event gives no extension', () => {
            configureTestBed(of('a\tb'), { ...csvEvent, key: 'x.TSV', name: 'x.TSV', extension: '' });
            fixture.detectChanges();
            expect(component.tableFormat).toBe('tsv');
        });

        it('offers no table for other text', () => {
            configureTestBed(of('hello'));
            fixture.detectChanges();
            expect(component.tableFormat).toBeUndefined();
            expect(fixture.nativeElement.querySelector('[data-testid="editor-mode-table"]')).toBeNull();
            expect(fixture.nativeElement.querySelector('app-csv-table')).toBeNull();
        });
    });
});
