import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { FileViewService } from './FileViewService';
import { revokeWhenWindowCloses } from '../../common/object-url';
import { DialogService } from 'primeng/dynamicdialog';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { firstValueFrom, Subject } from 'rxjs';
import { take, toArray } from 'rxjs/operators';
import { ActionOverlayService } from '../action-overlay.service';
import { ExplorerItem } from '../../common/explorer-item';
import { FileViewerShellComponent, ViewerShellData } from './file-viewer-shell/file-viewer-shell.component';
import { ObjectPropertiesComponent } from '../object-properties/object-properties.component';
import { ViewerRequest } from './viewer-request';
import { spyObj } from '../../../../../testing/spy-obj';

describe('FileViewService', () => {
    let service: FileViewService;
    let dialogService: MockedObject<DialogService>;
    let connector: MockedObject<Connector>;
    let overlay: MockedObject<ActionOverlayService>;
    let onClose: Subject<unknown>;

    const sd = { connectionId: 'c-1', rootId: 'b' };
    const file = (name: string): ExplorerItem => ({
        id: name, parentId: '', name, displayPath: name, isFolder: false,
        extension: name.slice(name.lastIndexOf('.') + 1),
    });
    const request = (...names: string[]): ViewerRequest => ({ storageDescriptor: sd, items: names.map(file), index: 0 });
    const shellData = (call = 0): ViewerShellData => vi.mocked(dialogService.open).mock.calls[call][1].data as ViewerShellData;

    beforeEach(() => {
        onClose = new Subject<unknown>();
        dialogService = spyObj<DialogService>('DialogService', ['open']);
        dialogService.open.mockImplementation(() => ({ onClose }) as any);
        connector = fakeConnector();
        overlay = spyObj<ActionOverlayService>('ActionOverlayService', ['markOpen', 'markClosed']);

        TestBed.configureTestingModule({
            providers: [
                FileViewService,
                { provide: DialogService, useValue: dialogService },
                { provide: ActionOverlayService, useValue: overlay },
            ]
        });

        service = TestBed.inject(FileViewService);
    });

    it('opens the viewer window with the request', async () => {
        service.open(request('a.txt'));

        expect(dialogService.open).toHaveBeenCalledTimes(1);

        expect(dialogService.open).toHaveBeenCalledWith(FileViewerShellComponent, expect.anything());
        expect(overlay.markOpen).toHaveBeenCalledTimes(1);
        const first = await firstValueFrom(shellData().requests);
        expect(first.items[0].name).toBe('a.txt');
    });

    it('keeps PrimeNG from taking the focus after the window opened', () => {
        service.open(request('a.pdf'));

        expect(vi.mocked(dialogService.open).mock.lastCall[1].focusOnShow).toBe(false);
    });

    // PrimeNG refuses a second dialog of one component without a word, which is how a second
    // file of the same kind used to be dropped.
    it('hands a second open to the open window instead of stacking another', async () => {
        service.open(request('a.png'));
        const seen = firstValueFrom(shellData().requests.pipe(take(2), toArray()));

        service.open(request('b.png'));

        expect(dialogService.open).toHaveBeenCalledTimes(1);
        expect((await seen).map(r => r.items[0].name)).toEqual(['a.png', 'b.png']);
    });

    it('opens a new window once the last one closed', () => {
        service.open(request('a.png'));
        onClose.next(undefined);
        service.open(request('b.png'));

        expect(dialogService.open).toHaveBeenCalledTimes(2);
        expect(overlay.markClosed).toHaveBeenCalledTimes(1);
    });

    // One config object mutated by every open handed one file's event to the next.
    it('builds a config of its own for every window', () => {
        service.open(request('a.txt'));
        onClose.next(undefined);
        service.open(request('b.txt'));

        const [, first] = vi.mocked(dialogService.open).mock.calls[0];
        const [, second] = vi.mocked(dialogService.open).mock.calls[1];
        expect(first).not.toBe(second);
        expect(first.data).not.toBe(second.data);
    });

    it('draws no PrimeNG header and leaves Esc to the window, which asks the editor first', () => {
        service.open(request('a.txt'));

        const [, config] = vi.mocked(dialogService.open).mock.calls[0];
        expect(config).toEqual(expect.objectContaining({
            modal: true, showHeader: false, closeOnEscape: false, styleClass: 'sv-viewer-window sv-sheet-window',
        }));
    });

    // Where a PDF opens (pdf.js, or a tab for a device connection) is the window's call.
    it('opens the window for a PDF too, without asking where it opens', () => {
        service.open(request('file.pdf'));

        expect(dialogService.open).toHaveBeenCalledTimes(1);

        expect(dialogService.open).toHaveBeenCalledWith(FileViewerShellComponent, expect.anything());
        expect(connector.mediaUrl).not.toHaveBeenCalled();
    });

    it('opens Properties in a dialog of its own', () => {
        service.viewProperties({ storageDescriptor: sd, key: 'a.txt' });

        expect(dialogService.open).toHaveBeenCalledTimes(1);

        expect(dialogService.open).toHaveBeenCalledWith(ObjectPropertiesComponent, expect.objectContaining({
            data: { event: expect.objectContaining({ key: 'a.txt' }) },
        }));
        expect(overlay.markOpen).toHaveBeenCalledTimes(1);
    });

    describe('revokeWhenWindowCloses', () => {
        const BLOB = 'blob:chrome-extension://abc/def';

        beforeEach(() => {
            vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
            vi.useFakeTimers();
        });
        afterEach(() => vi.useRealTimers());

        it('waits for the tab to close before revoking', () => {
            const tab = { closed: false } as Window;
            revokeWhenWindowCloses(tab, BLOB, 100);

            vi.advanceTimersByTime(500);
            expect(URL.revokeObjectURL, 'still open').not.toHaveBeenCalled();

            (tab as any).closed = true;
            vi.advanceTimersByTime(100);

            expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);

            expect(URL.revokeObjectURL).toHaveBeenCalledWith(BLOB);
        });

        // Counting reads of `closed` proves the interval stopped, not just that revoke
        // ran once -- a boolean guard would pass that.
        it('stops polling once revoked', () => {
            let closedReads = 0;
            const tab = { get closed() { closedReads++; return true; } } as unknown as Window;
            revokeWhenWindowCloses(tab, BLOB, 100);

            vi.advanceTimersByTime(100);
            const readsAtRevoke = closedReads;
            vi.advanceTimersByTime(1000);

            expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
            expect(closedReads).toBe(readsAtRevoke);
        });

        it('revokes immediately when the popup was blocked', () => {
            revokeWhenWindowCloses(null, BLOB, 100);

            expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);

            expect(URL.revokeObjectURL).toHaveBeenCalledWith(BLOB);
        });

        it('ignores a non-blob URL', () => {
            revokeWhenWindowCloses(null, 'https://s3.example.com/key', 100);

            expect(URL.revokeObjectURL).not.toHaveBeenCalled();
        });
    });
});
