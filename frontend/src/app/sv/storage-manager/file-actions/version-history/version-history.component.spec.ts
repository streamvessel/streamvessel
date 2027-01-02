import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MessageService } from 'primeng/api';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { of, Subject, throwError } from 'rxjs';
import type { MockedObject } from 'vitest';
import { Connector } from '../../connectors/connector';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { BucketVersioningFacts, ObjectVersion, ObjectVersionPage, RestoredVersion } from '../../service/dto/object-version';
import { DELETE_DELAY_MS, UndoService } from '../undo/undo.service';
import { versionName } from './version-history-model';
import { WriteConflict } from '../../service/dto/stored-file';
import { BucketVersioningStore } from '../../service/bucket-versioning-store.service';
import { FileViewService } from '../file-viewer/FileViewService';
import { FileDownloaderService } from '../file-downloader/file-downloader.service';
import { FileCompareService } from '../compare/file-compare.service';
import { VersionRestoreService } from './version-restore.service';
import { CHANGES_TOO_LARGE, VersionHistoryComponent, VersionHistoryData } from './version-history.component';
import { TEXT_GUARD_BYTES } from '../text-editor/text-guard';
import { FileDiffComponent } from '../compare/file-diff/file-diff.component';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';

@Pipe({ name: 'filesize', standalone: false })
class FilesizeStub implements PipeTransform {
    transform(value: unknown) { return value; }
}

describe('VersionHistoryComponent', () => {
    let scope: ConnectionScope;
    beforeEach(() => { scope = { connectionId: 'c1', rootId: 'bucket', ownsConnection: true }; });
    const item: ExplorerItem = { id: 'notes.txt', parentId: '', name: 'notes.txt', displayPath: 'notes.txt', isFolder: false, extension: 'txt' };
    const version = (versionId: string, minutesAgo: number, latest = false): ObjectVersion => ({
        key: 'notes.txt', versionId, latest, deleteMarker: false, size: 3, etag: `"${versionId}"`,
        lastModified: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    });

    let connector: MockedObject<Connector>;
    let messages: { add: ReturnType<typeof vi.fn> };
    let restorer: { restore: ReturnType<typeof vi.fn>; undo: ReturnType<typeof vi.fn>;
        purge: ReturnType<typeof vi.fn>; undelete: ReturnType<typeof vi.fn> };
    /** The bucket's facts as the store answers them; null (an older backend) offers neither Delete version nor Undo deletion. */
    let facts: BucketVersioningFacts | null = null;
    let fixture: ComponentFixture<VersionHistoryComponent>;
    let component: VersionHistoryComponent;
    let dialog: HTMLElement;
    /** What the storage says the bucket's versioning is now; a test changes it as the console would. */
    let bucketStatus: string;
    let store: { status: ReturnType<typeof vi.fn>; refresh: ReturnType<typeof vi.fn>; facts: ReturnType<typeof vi.fn> };

    function create(pages: (ObjectVersionPage | Subject<ObjectVersionPage>)[], status = 'ON', shown: ExplorerItem = item,
                    prepare?: (connector: MockedObject<Connector>) => void): void {
        connector = fakeConnector();
        const answers = [...pages];
        connector.listVersions!.mockImplementation(() => {
            const page = answers.shift()!;
            return page instanceof Subject ? page : of(page);
        });
        connector.readVersion!.mockReturnValue(of({ bytes: new TextEncoder().encode('text') }));
        connector.versionProperties!.mockReturnValue(of({ metadata: [], userMetadata: [] }));
        prepare?.(connector);
        messages = { add: vi.fn() };
        restorer = { restore: vi.fn(), undo: vi.fn(), purge: vi.fn(() => of(undefined)), undelete: vi.fn(() => of(undefined)) };
        bucketStatus = status;
        store = { status: vi.fn(() => of('ON')), refresh: vi.fn(() => of(bucketStatus)), facts: vi.fn(() => of(facts)) };
        TestBed.configureTestingModule({
            declarations: [VersionHistoryComponent, FilesizeStub, FileDiffComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: DynamicDialogConfig, useValue: { data: { scope, item: shown } satisfies VersionHistoryData } },
                { provide: DynamicDialogRef, useValue: { close: vi.fn() } },
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: BucketVersioningStore, useValue: store },
                { provide: VersionRestoreService, useValue: restorer },
                { provide: FileViewService, useValue: { open: vi.fn() } },
                { provide: FileDownloaderService, useValue: { download: vi.fn() } },
                { provide: FileCompareService, useValue: { open: vi.fn() } },
                { provide: MessageService, useValue: messages },
                UndoService,
                // The Changes diff reads the colour scheme, which keeps its setting in the store.
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
            ],
        });
        // The diff's own reads are its spec's: here it only has to be there.
        vi.spyOn(FileDiffComponent.prototype, 'ngOnInit').mockImplementation(() => undefined);
        fixture = TestBed.createComponent(VersionHistoryComponent);
        component = fixture.componentInstance;
        // The window PrimeNG would draw it in, so it is the topmost dialog the keys go to.
        dialog = document.createElement('div');
        dialog.className = 'p-dialog';
        dialog.appendChild(fixture.nativeElement);
        document.body.appendChild(dialog);
        fixture.detectChanges();
    }

    afterEach(() => {
        fixture?.destroy();
        dialog?.remove();
    });

    const selectedId = () => fixture.nativeElement.querySelector('[aria-selected="true"]')?.getAttribute('data-version-id');
    const press = (key: string) => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        fixture.detectChanges();
    };

    const text = (testId: string) => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim();

    it('totals the old versions in the head, says when the oldest is shown, and warns on a suspended bucket', () => {
        create([{ versions: [version('v3', 1, true), version('v2', 2), version('v1', 3)] }], 'SUSPENDED');

        expect(text('version-history-kept')).toBe('6 B kept in history');
        expect(text('version-history-oldest')).toContain('A renamed or moved file keeps its older history under its old name');
        expect(text('version-history-suspended')).toContain('New saves and deletes replace the file and keep no copy of the old one');
    });

    it('says an Azure file has no old versions because the account keeps none', () => {
        scope = { ...scope, connector: 'azure' };
        create([{ versions: [version('null', 1, true)] }], 'NOT_REPORTED');
        expect(text('version-history-unversioned')).toContain('This file has no old versions');
        expect(text('version-history-status')).toBeUndefined();
        expect(text('version-facts')).not.toContain('STANDARD');
        expect(text('version-id')).toBeUndefined();
    });

    it('shows a file deleted on Azure without a date, and offers to undo it', () => {
        scope = { ...scope, connector: 'azure' };
        facts = { status: 'NOT_REPORTED', canChange: false, deletedFiles: true };
        create([{ versions: [{ key: 'notes.txt', versionId: 'deleted', latest: true, deleteMarker: true }, version('v1', 5)] }],
            'NOT_REPORTED');
        facts = null;
        press('ArrowUp');

        expect(selectedId()).toBe('deleted');
        expect(text('version-detail')).toContain('Deleted, date not known');
        expect(text('version-detail')).toContain('Azure does not say when');
        expect(text('version-history-undelete')).toBeDefined();
        expect(text('version-history-unversioned')).toBeUndefined();
    });

    it('says how much is in the loaded part of a longer history, and no oldest line yet', () => {
        create([{ versions: [version('v3', 1, true), version('v2', 2)], next: { keyMarker: 'notes.txt', versionIdMarker: 'v2' } }]);

        expect(text('version-history-kept')).toBe('3 B kept in history in the 2 loaded');
        expect(text('version-history-oldest')).toBeUndefined();
        expect(text('version-history-suspended')).toBeUndefined();
    });

    it('reads each version once, however often it is selected, and only for Preview', () => {
        // It opens on v2, the version before the current one.
        create([{ versions: [version('v3', 1, true), version('v2', 2), version('v1', 3)] }]);
        const readsOf = (id: string) => connector.readVersion!.mock.calls.filter(call => call[1].versionId === id).length;
        // Changes reads both files itself.
        expect(readsOf('v2')).toBe(0);

        component.setDetailView('preview');
        press('ArrowDown');
        press('ArrowUp');
        component.setDetailView('preview');

        expect(readsOf('v2')).toBe(1);
        expect(connector.versionProperties!.mock.calls.filter(call => call[1].versionId === 'v2')).toHaveLength(1);
    });

    describe('Changes and Preview', () => {
        const el = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
        const hostedDiff = () => fixture.debugElement.query(debug => debug.componentInstance instanceof FileDiffComponent)
            ?.componentInstance as FileDiffComponent | undefined;

        it('opens an older text version on what changed since it, older on the left, unified', () => {
            create([{ versions: [version('v3', 1, true), version('v2', 2)] }]);

            expect(component.detailView).toBe('changes');
            expect(el('version-changes')?.textContent).toContain('Changed since this version');
            const diff = hostedDiff()!;
            expect(diff.embedded).toBe(true);
            expect(diff.layout).toBe('unified');
            expect(diff.pair.left.versionId).toBe('v2');
            expect(diff.pair.right.scope.version).toBeUndefined();
            expect(el('version-preview')).toBeNull();
        });

        it('shows the version itself on Preview', () => {
            create([{ versions: [version('v3', 1, true), version('v2', 2)] }]);

            component.setDetailView('preview');
            fixture.detectChanges();

            expect(el('version-changes')).toBeNull();
            expect(el('version-preview')?.textContent).toContain('text');
        });

        it('offers no Changes on the file as it is now', () => {
            create([{ versions: [version('v3', 1, true), version('v2', 2)] }]);
            press('ArrowUp');

            expect(component.detailView).toBe('preview');
            expect(el('version-detail-view')).toBeNull();
        });

        it('opens a file of a kind it does not know on Preview: Changes waits to be asked for', () => {
            const unknown: ExplorerItem = { ...item, id: 'firmware.img', name: 'firmware.img', displayPath: 'firmware.img', extension: 'img' };
            create([{ versions: [version('v3', 1, true), version('v2', 2)] }], 'ON', unknown);

            expect(component.detailView).toBe('preview');
            expect(hostedDiff()).toBeUndefined();
        });

        it('withdraws Changes, with the reason, past the editor\'s size guard', () => {
            create([{ versions: [version('v3', 1, true), { ...version('v2', 2), size: TEXT_GUARD_BYTES + 1 }] }]);

            expect(component.detailView).toBe('preview');
            expect(el('version-detail-view')).toBeNull();
            expect(el('version-changes-withdrawn')?.textContent).toContain(CHANGES_TOO_LARGE.slice(0, 30));
        });
    });

    it('keeps the selected version selected after Load older, and the arrow keys move on from it', () => {
        create([
            { versions: [version('v3', 1, true), version('v2', 2)], next: { keyMarker: 'notes.txt', versionIdMarker: 'v2' } },
            { versions: [version('v1', 3)] },
        ]);
        press('ArrowDown');
        expect(selectedId()).toBe('v2');

        component.loadOlder();
        fixture.detectChanges();

        expect(selectedId()).toBe('v2');
        press('ArrowDown');
        expect(selectedId()).toBe('v1');
        press('ArrowUp');
        expect(selectedId()).toBe('v2');
    });

    it('drops an older page still loading when the list starts over, so it never lands on the new first page', () => {
        const older = new Subject<ObjectVersionPage>();
        create([
            { versions: [version('v3', 1, true), version('v2', 2)], next: { keyMarker: 'notes.txt', versionIdMarker: 'v2' } },
            older,
            { versions: [version('v4', 0, true), version('v3', 1)], next: { keyMarker: 'notes.txt', versionIdMarker: 'v3' } },
        ]);
        component.loadOlder();
        component.loadFirst();
        older.next({ versions: [version('v1', 3)] });
        fixture.detectChanges();

        expect(component.rows.map(row => row.version.versionId)).toEqual(['v4', 'v3']);
        expect(older.observed).toBe(false);
    });

    it('restores, offers Undo, and Undo puts back the version the restore replaced', () => {
        const restored: RestoredVersion = { key: 'notes.txt', versionId: 'v4', etag: '"v4"', restoredFromVersionId: 'v2', replacedVersionId: 'v3' };
        create([
            { versions: [version('v3', 1, true), version('v2', 2)] },
            { versions: [version('v4', 0, true), version('v3', 1), version('v2', 2)] },
            { versions: [version('v5', 0, true), version('v4', 0), version('v3', 1), version('v2', 2)] },
        ]);
        restorer.restore.mockReturnValue(of(restored));
        restorer.undo.mockReturnValue(of({ ...restored, versionId: 'v5', restoredFromVersionId: 'v3' }));
        press('ArrowDown');

        component.askRestore();
        component.confirmRestore();
        fixture.detectChanges();

        // Pinned to the current version as the list showed it, its ETag included.
        expect(restorer.restore).toHaveBeenCalledWith(scope, item, expect.objectContaining({ versionId: 'v2' }),
            expect.objectContaining({ versionId: 'v3', etag: '"v3"' }));
        expect(selectedId()).toBe('v4');
        fixture.nativeElement.querySelector('[data-testid="version-history-undo"]').click();
        fixture.detectChanges();

        expect(restorer.undo).toHaveBeenCalledWith(scope, item, restored);
        expect(selectedId()).toBe('v5');
        expect(component.barNotice?.text).toContain('Undone');
        // Undo restored v3, and its version says so as a restore's does.
        expect(component.rows[0].note).toMatch(/^Restored from /);
    });

    it('keeps the restore\'s toast until it is dismissed', () => {
        vi.useFakeTimers();
        try {
            create([
                { versions: [version('v3', 1, true), version('v2', 2)] },
                { versions: [version('v4', 0, true), version('v3', 1), version('v2', 2)] },
            ]);
            restorer.restore.mockReturnValue(of({ key: 'notes.txt', versionId: 'v4', restoredFromVersionId: 'v2', replacedVersionId: 'v3' }));
            press('ArrowDown');
            component.askRestore();
            component.confirmRestore();
            vi.advanceTimersByTime(60_000);
            fixture.detectChanges();
            expect(text('version-history-toast')).toContain('Restored the');

            fixture.nativeElement.querySelector('[data-testid="version-history-toast-close"]').click();
            fixture.detectChanges();
            expect(text('version-history-toast')).toBeUndefined();
        } finally {
            vi.useRealTimers();
        }
    });

    it('titles both sides of Compare with their time, the right one as current', () => {
        create([{ versions: [version('v3', 1, true), version('v2', 2)] }]);
        press('ArrowDown');

        component.compareWithCurrent();

        const pair = vi.mocked(TestBed.inject(FileCompareService).open).mock.calls[0][0];
        expect(pair.left.label).toMatch(/\d:\d\d:\d\d/);
        expect(pair.right.label).toMatch(/\d:\d\d:\d\d.* · current$/);
    });

    it('reads the bucket\'s versioning afresh on opening, not the session\'s answer', () => {
        // The session's answer says ON (store.status); the storage says SUSPENDED now.
        create([{ versions: [version('v3', 1, true), version('v2', 2)] }], 'SUSPENDED');

        expect(store.refresh).toHaveBeenCalledWith(scope);
        expect(text('version-history-status')).toBe('SUSPENDED');
        expect(text('version-history-suspended')).toContain('keep no copy of the old one');
    });

    it('asks again, and does not restore, when versioning was suspended since the dialog opened', () => {
        const nullCurrent = { ...version('null', 1, true) };
        create([{ versions: [nullCurrent, version('v2', 2)] }], 'ON');
        restorer.restore.mockReturnValue(of({ key: 'notes.txt', restoredFromVersionId: 'v2' }));
        press('ArrowDown');
        component.askRestore();
        expect(component.confirming).toContain('the current one stays in the history');

        bucketStatus = 'SUSPENDED';
        component.confirmRestore();
        fixture.detectChanges();

        expect(restorer.restore).not.toHaveBeenCalled();
        expect(component.restoring).toBe(false);
        expect(text('version-history-confirm')).toContain('This bucket\'s versioning has just changed.');
        expect(text('version-history-confirm')).toContain('the current file will be replaced and not kept');
        expect(text('version-history-status')).toBe('SUSPENDED');

        // Confirmed again on the new wording, it restores.
        component.confirmRestore();
        expect(restorer.restore).toHaveBeenCalledTimes(1);
    });

    it('asks again when versioning was turned back on since the dialog opened', () => {
        create([{ versions: [version('null', 1, true), version('v2', 2)] }], 'SUSPENDED');
        restorer.restore.mockReturnValue(of({ key: 'notes.txt', restoredFromVersionId: 'v2' }));
        press('ArrowDown');
        component.askRestore();
        expect(component.confirming).toContain('replaced and not kept');

        bucketStatus = 'ON';
        component.confirmRestore();
        fixture.detectChanges();

        expect(restorer.restore).not.toHaveBeenCalled();
        expect(text('version-history-confirm')).toContain('This bucket\'s versioning has just changed.');
        expect(text('version-history-confirm')).toContain('the current one stays in the history');
        expect(text('version-history-suspended')).toBeUndefined();
    });

    it('restores on the state it showed when the fresh read fails', () => {
        create([{ versions: [version('v3', 1, true), version('v2', 2)] }], 'ON');
        restorer.restore.mockReturnValue(of({ key: 'notes.txt', restoredFromVersionId: 'v2' }));
        press('ArrowDown');
        component.askRestore();

        bucketStatus = 'UNKNOWN';
        component.confirmRestore();

        expect(restorer.restore).toHaveBeenCalledTimes(1);
    });

    describe('Delete version', () => {
        const ownerFacts: BucketVersioningFacts = { status: 'ON', canChange: true, deletedFiles: true };
        beforeEach(() => { facts = ownerFacts; vi.useFakeTimers(); });
        afterEach(() => { facts = null; vi.useRealTimers(); });

        const button = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

        it('asks in red with the space it frees, holds the delete 5 s for Undo, and selects the next row down', () => {
            create([{ versions: [version('v3', 1, true), version('v2', 2), version('v1', 3)] }]);
            // It opens on the newest version below the current file.
            expect(selectedId()).toBe('v2');

            button('version-history-purge')!.click();
            fixture.detectChanges();
            expect(button('version-history-confirm')!.textContent).toContain('It frees');
            expect(button('version-history-bar')!.classList).toContain('is-danger');

            button('version-history-confirm-purge')!.click();
            fixture.detectChanges();
            expect(component.rows.map(row => row.version.versionId)).toEqual(['v3', 'v1']);
            expect(selectedId()).toBe('v1');
            expect(restorer.purge).not.toHaveBeenCalled();

            vi.advanceTimersByTime(DELETE_DELAY_MS);
            expect(restorer.purge).toHaveBeenCalledWith(scope, item, expect.objectContaining({ versionId: 'v2' }));
        });

        it('takes its toast away once the delete is sent, unlike a restore\'s', () => {
            create([{ versions: [version('v3', 1, true), version('v2', 2)] }]);
            press('ArrowDown');
            component.askPurge();
            component.confirmPurge();
            fixture.detectChanges();
            expect(text('version-history-toast')).toContain('Deleted the');

            vi.advanceTimersByTime(DELETE_DELAY_MS);
            fixture.detectChanges();

            expect(restorer.purge).toHaveBeenCalledTimes(1);
            expect(text('version-history-toast')).toBeUndefined();
        });

        it('sends nothing on Undo, and the version is back in the list', () => {
            create([
                { versions: [version('v3', 1, true), version('v2', 2)] },
                { versions: [version('v3', 1, true), version('v2', 2)] },
            ]);
            press('ArrowDown');
            component.askPurge();
            component.confirmPurge();
            fixture.detectChanges();

            button('version-history-undo')!.click();
            vi.advanceTimersByTime(DELETE_DELAY_MS * 2);
            fixture.detectChanges();

            expect(restorer.purge).not.toHaveBeenCalled();
            expect(component.rows.map(row => row.version.versionId)).toEqual(['v3', 'v2']);
            expect(selectedId()).toBe('v2');
        });

        it('sends a held delete before Undo deletion, so it cannot land on the file brought back', async () => {
            const marker: ObjectVersion = { ...version('m1', 0, true), deleteMarker: true };
            create([
                { versions: [marker, version('v2', 2), version('v1', 3)] },
                { versions: [version('v1', 3, true)] },
            ]);
            component.askPurge();
            component.confirmPurge();
            component.choose(component.rows[0]);
            fixture.detectChanges();

            button('version-history-undelete')!.click();
            await vi.advanceTimersByTimeAsync(0);

            expect(restorer.purge).toHaveBeenCalledWith(scope, item, expect.objectContaining({ versionId: 'v2' }));
            expect(restorer.purge.mock.invocationCallOrder[0]).toBeLessThan(restorer.undelete.mock.invocationCallOrder[0]);
            vi.advanceTimersByTime(DELETE_DELAY_MS);
            expect(restorer.purge).toHaveBeenCalledTimes(1);
        });

        it('does not undelete when the held delete fails', async () => {
            const marker: ObjectVersion = { ...version('m1', 0, true), deleteMarker: true };
            create([
                { versions: [marker, version('v2', 2), version('v1', 3)] },
                { versions: [marker, version('v2', 2), version('v1', 3)] },
            ]);
            restorer.purge.mockReturnValue(throwError(() => new Error('denied')));
            component.askPurge();
            component.confirmPurge();
            component.choose(component.rows[0]);
            fixture.detectChanges();

            button('version-history-undelete')!.click();
            await vi.advanceTimersByTimeAsync(0);

            expect(restorer.undelete).not.toHaveBeenCalled();
            expect(component.barNotice?.tone).toBe('error');
            expect(component.restoring).toBe(false);
        });

        it('waits for a delete already sent and not yet answered before Undo deletion', async () => {
            const marker: ObjectVersion = { ...version('m1', 0, true), deleteMarker: true };
            create([
                { versions: [marker, version('v2', 2), version('v1', 3)] },
                { versions: [version('v1', 3, true)] },
            ]);
            const answer = new Subject<void>();
            restorer.purge.mockReturnValue(answer);
            component.askPurge();
            component.confirmPurge();
            await vi.advanceTimersByTimeAsync(DELETE_DELAY_MS);
            expect(restorer.purge).toHaveBeenCalledTimes(1);
            component.choose(component.rows[0]);
            fixture.detectChanges();

            button('version-history-undelete')!.click();
            await vi.advanceTimersByTimeAsync(0);
            expect(restorer.undelete).not.toHaveBeenCalled();

            answer.complete();
            await vi.advanceTimersByTimeAsync(0);
            expect(restorer.undelete).toHaveBeenCalledTimes(1);
        });

        it('keeps a deleted version out of the list when older pages load', async () => {
            create([
                { versions: [version('v3', 1, true), version('v2', 2)], next: { keyMarker: 'notes.txt', versionIdMarker: 'v2' } },
                { versions: [version('v1', 3)] },
            ]);
            component.askPurge();
            component.confirmPurge();
            await vi.advanceTimersByTimeAsync(DELETE_DELAY_MS);
            expect(restorer.purge).toHaveBeenCalledWith(scope, item, expect.objectContaining({ versionId: 'v2' }));

            component.loadOlder();
            fixture.detectChanges();

            expect(component.rows.map(row => row.version.versionId)).toEqual(['v3', 'v1']);
        });

        it('hands the held delete to the app\'s Undo bar on close, which sends it only when its time runs out', () => {
            // Built once: a name says the second, and the clock moves on below.
            const v2 = version('v2', 2);
            create([{ versions: [version('v3', 1, true), v2] }]);
            const undoBar = TestBed.inject(UndoService);
            press('ArrowDown');
            component.askPurge();
            component.confirmPurge();
            vi.advanceTimersByTime(2000);
            fixture.destroy();

            expect(restorer.purge).not.toHaveBeenCalled();
            expect(undoBar.current?.message).toBe(`Deleted the ${versionName(v2)} version of ${item.name}.`);
            expect(undoBar.current?.lifeMs).toBe(DELETE_DELAY_MS - 2000);
            vi.advanceTimersByTime(DELETE_DELAY_MS - 2000);
            expect(restorer.purge).toHaveBeenCalledWith(scope, item, expect.objectContaining({ versionId: 'v2' }));
        });

        it('sends nothing when Undo is pressed on the app\'s bar after the dialog closed', () => {
            create([{ versions: [version('v3', 1, true), version('v2', 2)] }]);
            const undoBar = TestBed.inject(UndoService);
            press('ArrowDown');
            component.askPurge();
            component.confirmPurge();
            fixture.destroy();

            undoBar.undo();
            vi.advanceTimersByTime(DELETE_DELAY_MS * 2);
            expect(restorer.purge).not.toHaveBeenCalled();
        });

        it('says a failure after the dialog closed in the app\'s own toast, naming the file and the version', async () => {
            const v2 = version('v2', 2);
            create([{ versions: [version('v3', 1, true), v2] }]);
            restorer.purge.mockReturnValue(throwError(() => new Error('Access Denied')));
            press('ArrowDown');
            component.askPurge();
            component.confirmPurge();
            fixture.destroy();
            await vi.advanceTimersByTimeAsync(DELETE_DELAY_MS);

            expect(restorer.purge).toHaveBeenCalledTimes(1);
            expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({
                severity: 'error', summary: 'Version not deleted',
                detail: expect.stringContaining(`The ${versionName(v2)} version of ${item.name} was not deleted.`),
            }));
        });

        it('drops the held delete when the page goes away, as an Undo\'s delete is dropped', () => {
            create([{ versions: [version('v3', 1, true), version('v2', 2)] }]);
            press('ArrowDown');
            component.askPurge();
            component.confirmPurge();
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            vi.advanceTimersByTime(DELETE_DELAY_MS * 2);
            fixture.destroy();
            expect(restorer.purge).not.toHaveBeenCalled();
        });

        it('is never offered on the current file', () => {
            create([{ versions: [version('v3', 1, true), version('v2', 2)] }]);
            component.choose(component.rows[0]);
            fixture.detectChanges();
            expect(button('version-history-purge')).toBeNull();
        });

        it('is not offered where the backend does not say it can', () => {
            facts = null;
            create([{ versions: [version('v3', 1, true), version('v2', 2)] }]);
            press('ArrowDown');
            fixture.detectChanges();
            expect(button('version-history-purge')).toBeNull();
        });

        it('gives a deletion no size', () => {
            const marker: ObjectVersion = { ...version('m1', 0, true), deleteMarker: true, size: 0 };
            create([{ versions: [marker, version('v2', 2)] }]);
            component.choose(component.rows[0]);
            expect(component.selectedSize).toBe('');
        });

        it('brings a deleted file back with Undo deletion', () => {
            const marker: ObjectVersion = { ...version('m1', 0, true), deleteMarker: true };
            create([
                { versions: [marker, version('v2', 2)] },
                { versions: [version('v2', 2, true)] },
            ]);
            component.choose(component.rows[0]);
            fixture.detectChanges();

            button('version-history-undelete')!.click();
            fixture.detectChanges();

            expect(restorer.undelete).toHaveBeenCalledWith(scope, item);
            expect(component.barNotice?.text).toBe('The file is back.');
            expect(component.rows.map(row => row.version.versionId)).toEqual(['v2']);
        });
    });

    it('reloads the list and says so when someone saved a newer version first', () => {
        create([
            { versions: [version('v3', 1, true), version('v2', 2)] },
            { versions: [version('v9', 0, true), version('v3', 1), version('v2', 2)] },
        ]);
        restorer.restore.mockReturnValue(throwError(() => new WriteConflict()));
        press('ArrowDown');

        component.askRestore();
        component.confirmRestore();
        fixture.detectChanges();

        expect(component.barNotice?.text).toBe('Someone saved a newer version. The list has been refreshed.');
        expect(component.rows[0].version.versionId).toBe('v9');
        expect(component.toast).toBeNull();
    });

    it('offers no compare with the current file once the file is deleted', () => {
        const deleted: ObjectVersion = { ...version('m1', 0, true), deleteMarker: true, size: undefined };
        create([{ versions: [deleted, version('v2', 2)] }]);
        component.choose(component.rows.find(row => row.version.versionId === 'v2'));

        expect(component.showsCompare()).toBe(false);
    });

    // A suspended bucket rewrites the "null" version with each save, so its id alone names nothing.
    it('reads the "null" version again once a save has rewritten it', () => {
        const nullAt = (etag: string): ObjectVersion => ({ ...version('null', 0, true), etag });
        create([
            { versions: [nullAt('"a"'), version('v1', 3)] },
            { versions: [nullAt('"b"'), version('v1', 3)] },
        ], 'SUSPENDED');
        component.choose(component.rows[0]);
        component.loadFirst('null');
        fixture.detectChanges();

        expect(connector.readVersion!.mock.calls.filter(call => call[1].versionId === 'null')).toHaveLength(2);
    });

    it('keeps the list and says so when older versions cannot be read', () => {
        create([
            { versions: [version('v3', 1, true), version('v2', 2)], next: { keyMarker: 'notes.txt', versionIdMarker: 'v2' } },
            { versions: [] },
        ]);
        connector.listVersions!.mockReturnValueOnce(throwError(() => new Error('Network down')));

        component.loadOlder();
        fixture.detectChanges();

        expect(component.rows.map(row => row.version.versionId)).toEqual(['v3', 'v2']);
        expect(component.barNotice?.tone).toBe('error');
        expect(component.loadingOlder).toBe(false);
    });

    it('frees the image it read for one version when another is chosen, and on close', async () => {
        const picture: ExplorerItem = { ...item, id: 'photo.png', name: 'photo.png', displayPath: 'photo.png', extension: 'png' };
        const shot = (versionId: string, minutesAgo: number, latest = false) => ({ ...version(versionId, minutesAgo, latest), key: 'photo.png' });
        const revoke = vi.spyOn(URL, 'revokeObjectURL');
        create([{ versions: [shot('v2', 1, true), shot('v1', 2)] }], 'ON', picture, fake => {
            fake.versionLink!.mockReturnValue(of(undefined));
            fake.versionStream!.mockImplementation(() => of(new Blob(['png']).stream()));
        });
        component.choose(component.rows[1]);
        await vi.waitFor(() => expect(component.preview.kind).toBe('image'));
        const first = (component.preview as { url: string }).url;
        expect(first).toMatch(/^blob:/);

        component.choose(component.rows[0]);
        expect(revoke).toHaveBeenCalledWith(first);
        await vi.waitFor(() => expect(component.preview.kind).toBe('image'));
        const second = (component.preview as { url: string }).url;

        fixture.destroy();
        expect(revoke).toHaveBeenCalledWith(second);
        revoke.mockRestore();
    });

    // The request is out: stopping it would leave its outcome unknown, so it finishes unseen.
    it('lets a restore finish after the dialog closes, and touches nothing of the closed dialog', () => {
        const answer = new Subject<RestoredVersion>();
        create([{ versions: [version('v3', 1, true), version('v2', 2)] }]);
        restorer.restore.mockReturnValue(answer);
        press('ArrowDown');
        component.askRestore();
        component.confirmRestore();
        const lists = connector.listVersions!.mock.calls.length;

        fixture.destroy();
        expect(answer.observed).toBe(true);
        answer.next({ key: 'notes.txt', versionId: 'v4', restoredFromVersionId: 'v2', replacedVersionId: 'v3' });
        answer.complete();

        expect(component.toast).toBeNull();
        expect(connector.listVersions!.mock.calls.length).toBe(lists);
    });
});
