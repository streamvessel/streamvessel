import type { Mock, MockedObject, MockInstance } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { DialogService, DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { MessageService } from 'primeng/api';
import { NgxFilesizeModule } from 'ngx-filesize';
import { EMPTY, of, ReplaySubject, Subject, throwError } from 'rxjs';
import { FileOpeningComponent } from './file-opening.component';
import { FileViewerShellComponent, OFFICE_PREVIEW_MAX_BYTES } from './file-viewer-shell.component';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { Connector } from '../../../connectors/connector';
import { fakeConnector, FAKE_CAPABILITIES } from '../../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../../connectors/testing/fake-registry';
import { ConnectionTypeResolver } from '../../../service/connection-type-resolver';
import { ConnectionTypeEnum } from '../../../service/dto/S3Connection';
import { PackagedOriginAccessService } from '../../../../../service/packaged-origin-access.service';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { FileDownloaderService } from '../../file-downloader/file-downloader.service';
import { ShareDialogService } from '../../../share/share-dialog.service';
import { ImageViewerComponent, SVG_SOURCE_REASON } from '../../../../common/components/viewers/image-viewer/image-viewer.component';
import { PdfViewerComponent } from '../../../../common/components/viewers/pdf-viewer/pdf-viewer.component';
import { OfficeViewerComponent } from '../../../../common/components/viewers/office-viewer/office-viewer.component';
import { LegacyVideoPlayerComponent } from '../../../../common/components/viewers/legacy-video-player/legacy-video-player.component';
import { ObjectPropertiesComponent } from '../../object-properties/object-properties.component';
import { ExplorerItem } from '../../../common/explorer-item';
import { ViewerRequest } from '../viewer-request';
import { LeaveGuard, ViewerHost } from '../viewer-host';
import { TextEditorChanges } from '../../text-editor/text-editor-changes.service';
import { ActionOverlayService } from '../../action-overlay.service';
import { TextEditorComponent } from '../../text-editor/text-editor.component';
import { environment } from '../../../../../../environments/environment';
import { BrowserReadBlocked } from '../../../common/cors-remedy/browser-read-blocked';
import { UnsupportedOnTarget } from '../../../service/dto/unsupported-on-target';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../../service/runtime/testing/fake-key-value-storage';
import { spyObj } from '../../../../../../testing/spy-obj';
import { BucketVersioningStore } from '../../../service/bucket-versioning-store.service';
import { FileDiffComponent } from '../../compare/file-diff/file-diff.component';
import { ComparePair } from '../../compare/compare-side';
import { VersionToShow } from '../../version-history/viewer-history-bar/viewer-history-bar.component';

describe('FileViewerShellComponent', () => {
    let fixture: ComponentFixture<FileViewerShellComponent>;
    let shell: FileViewerShellComponent;
    let connector: MockedObject<Connector>;
    let requests: ReplaySubject<ViewerRequest>;
    let ref: {
        onClose: Subject<unknown>;
        close: Mock;
    };
    let dialogService: MockedObject<DialogService>;
    let maximize: Mock;
    let types: MockedObject<ConnectionTypeResolver>;
    let downloader: MockedObject<FileDownloaderService>;
    let sharer: MockedObject<ShareDialogService>;
    let analytics: MockedObject<AnalyticsService>;
    let dialogEl: HTMLElement;

    const sd = { connectionId: 'c-1', rootId: 'b' };
    const file = (name: string, extra: Partial<ExplorerItem> = {}): ExplorerItem => ({
        id: 'pics/' + name, parentId: 'pics/', name, displayPath: 'pics/' + name, isFolder: false,
        extension: name.slice(name.lastIndexOf('.') + 1), ...extra,
    });
    const el = (testId: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    const text = (testId: string) => el(testId)?.textContent?.trim();
    const hostedImage = () => fixture.debugElement.query(debug => debug.componentInstance instanceof ImageViewerComponent);

    function open(items: ExplorerItem[], index = 0): void {
        requests.next({ storageDescriptor: sd, items, index });
        fixture.detectChanges();
    }

    async function settle(): Promise<void> {
        await fixture.whenStable();
        fixture.detectChanges();
    }

    function key(keyName: string, target: EventTarget = document.body): void {
        target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true }));
    }

    beforeEach(() => {
        connector = fakeConnector();
        connector.mediaUrl.mockImplementation((_scope, id) => of({ presignedLink: 'blob:x/' + id }));
        // Images and media stream from this link; a device's object URL stands in for it.
        connector.streamingUrl.mockImplementation((_scope, id) => of('blob:x/' + id));
        requests = new ReplaySubject<ViewerRequest>(1);
        ref = { onClose: new Subject(), close: vi.fn() };
        maximize = vi.fn();
        dialogService = spyObj<DialogService>('DialogService', ['open', 'getInstance']);
        const dialog = { maximized: false, maximize };
        maximize.mockImplementation(() => { dialog.maximized = !dialog.maximized; });
        dialogService.getInstance.mockReturnValue(dialog as any);
        types = spyObj<ConnectionTypeResolver>('ConnectionTypeResolver', ['typeOf']);
        types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
        downloader = spyObj<FileDownloaderService>('FileDownloaderService', ['download', 'openWithDefaultApp'], { opensWithDefaultApp: false });
        downloader.openWithDefaultApp.mockReturnValue(EMPTY);
        sharer = spyObj<ShareDialogService>('ShareDialogService', ['open']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackViewFile']);
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

        TestBed.configureTestingModule({
            declarations: [FileViewerShellComponent, FileOpeningComponent, ImageViewerComponent, PdfViewerComponent, OfficeViewerComponent, FileDiffComponent],
            imports: [NgxFilesizeModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                // The PDF viewer reads the colour scheme, which keeps its setting in the store.
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: DynamicDialogConfig, useValue: { data: { requests } } },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: DialogService, useValue: dialogService },
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: ConnectionTypeResolver, useValue: types },
                { provide: PackagedOriginAccessService, useValue: { ensureForTransferUrl: () => Promise.resolve(true) } },
                { provide: AnalyticsService, useValue: analytics },
                { provide: FileDownloaderService, useValue: downloader },
                { provide: ShareDialogService, useValue: sharer },
                MessageService,
                { provide: ActionOverlayService, useValue: spyObj<ActionOverlayService>('ActionOverlayService', ['markOpen', 'markClosed']) },
            ],
        });
        fixture = TestBed.createComponent(FileViewerShellComponent);
        shell = fixture.componentInstance;
        // The shell answers keys only while its own dialog is the topmost one.
        dialogEl = document.createElement('div');
        dialogEl.className = 'p-dialog';
        dialogEl.appendChild(fixture.nativeElement);
        document.body.appendChild(dialogEl);
        fixture.detectChanges();
    });

    afterEach(() => dialogEl.remove());

    it('takes the focus as it opens', () => {
        expect(document.activeElement).toBe(el('viewer-shell'));
    });

    describe('header', () => {
        it('names the file, shows its path and its type and size', () => {
            open([file('cat.png', { size: 2048 })]);

            expect(text('viewer-name')).toBe('cat.png');
            expect(text('viewer-path')).toBe('pics/cat.png');
            expect(text('viewer-chip-type')).toBe('PNG');
            expect(text('viewer-chip-size')).toBe('2.05 kB');
            expect(el('viewer-chip-readonly')).toBeNull();
        });

        it('never shows an archive id', () => {
            open([file('cat.png', { id: 'a/b.zip!/cat.png', displayPath: 'a/b.zip!/cat.png' })]);

            expect(text('viewer-path')).toBe('a/b.zip › cat.png');
        });

        it('says when the file cannot be changed', () => {
            open([file('cat.png', { permission: 'READ' })]);

            expect(el('viewer-chip-readonly')).not.toBeNull();
        });

        it('offers the actions the connector allows for the item, and no others', () => {
            connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, share: 'none', properties: false });
            open([file('cat.png')]);

            expect(el('viewer-download')).not.toBeNull();
            expect(el('viewer-open-tab')).not.toBeNull();
            expect(el('viewer-copy-link')).toBeNull();
            expect(el('viewer-properties')).toBeNull();
            expect(el('viewer-close')).not.toBeNull();
        });
    });

    describe('content', () => {
        it('hosts the viewer for the file, with a config of its own', () => {
            open([file('cat.png')]);

            const image = hostedImage();
            expect(image, 'image viewer').not.toBeNull();
            expect(image.componentInstance.url).toBe('blob:x/pics/cat.png');
            expect(analytics.trackViewFile).toHaveBeenCalledWith('png', undefined);
        });

        // The link resolves, then the image viewer holds the spinner until the image has loaded.
        it('shows the spinner until the file resolves and the viewer has loaded it', () => {
            const link = new Subject<string>();
            connector.streamingUrl.mockReturnValue(link);
            open([file('cat.png')]);

            expect(el('viewer-loading')).not.toBeNull();

            link.next('https://signed/cat.png');
            fixture.detectChanges();
            expect(el('viewer-loading')).not.toBeNull();

            hostedImage().componentInstance.onLoad();
            fixture.detectChanges();
            expect(el('viewer-loading')).toBeNull();
        });

        it('shows what the viewer reports of the file, until the next file', () => {
            open([file('a.png'), file('b.png')]);
            hostedImage().componentInstance['host'].describe('4000 × 3000');
            fixture.detectChanges();
            expect(text('viewer-chip-details')).toBe('4000 × 3000');

            void shell.next();
            fixture.detectChanges();
            expect(el('viewer-chip-details')).toBeNull();
        });

        // An image the browser cannot decode is the window's error state, never a broken image.
        it('replaces an image that fails to load with the error state and Download', () => {
            // Two different links: a renewal to the same link fails at once.
            connector.streamingUrl.mockReturnValueOnce(of('https://signed/1')).mockReturnValueOnce(of('https://signed/2'));
            open([file('scan.png')]);
            const image = hostedImage().componentInstance;
            // The first failure renews the link, which may have expired; the second is the file's.
            image.onError();
            fixture.detectChanges();
            expect(hostedImage()).not.toBeNull();
            image.onError();
            fixture.detectChanges();

            expect(hostedImage()).toBeNull();
            expect(el('viewer-state-error')).not.toBeNull();
            expect(text('viewer-state-title')).toBe("This browser can't show this image (PNG)");
            expect(el('viewer-state-download')).not.toBeNull();
        });

        it('shows why a file cannot be shown, and offers Download', () => {
            connector.streamingUrl.mockReturnValue(throwError(() => new Error('Access Denied')));
            open([file('cat.png')]);

            expect(el('viewer-state-error')).not.toBeNull();
            expect(text('viewer-state-reason')).toBe('Failed to preview file: Access Denied');
            expect(el('viewer-loading')).toBeNull();
        });

        describe('a read the browser refused', () => {
            it('hands the error state to the remedy, which knows the bucket', () => {
                const refused = new BrowserReadBlocked({ connectionId: 'c-1', rootId: 'b' }, 'pics/cat.png', 'https://signed/1');
                connector.streamingUrl.mockReturnValue(throwError(() => refused));
                open([file('cat.png')]);

                expect(el('viewer-state-blocked')).not.toBeNull();
                expect(el('viewer-state-error')).toBeNull();
                expect(shell.blocked).toBe(refused);
            });

            it('turns the PDF viewer\'s own refused fetch into one, with the link it read', async () => {
                connector.streamingUrl.mockReturnValue(of('https://signed/doc.pdf'));
                open([file('doc.pdf')]);
                await settle();

                const pdf = fixture.debugElement.query(debug => debug.componentInstance instanceof PdfViewerComponent);
                pdf.componentInstance['host'].fail('The PDF could not be loaded (Failed to fetch).', { browserRead: true });
                fixture.detectChanges();

                expect(el('viewer-state-blocked')).not.toBeNull();
                expect(shell.blocked?.bucket).toBe('b');
                expect(shell.blocked?.key).toBe('pics/doc.pdf');
                expect(shell.blocked?.link).toBe('https://signed/doc.pdf');
            });

            it('keeps the plain error state where there is no file read to explain', () => {
                shell.storageDescriptor = sd;
                shell.fail('Failed', { browserRead: true });
                fixture.detectChanges();

                expect(shell.blocked).toBeUndefined();
                expect(el('viewer-state-error')).not.toBeNull();
            });
        });

        it('tries again in the mode the file was opened in', () => {
            connector.streamingUrl.mockReturnValue(throwError(() => new Error('boom')));
            requests.next({ storageDescriptor: sd, items: [file('cat.png')], index: 0, edit: true });
            fixture.detectChanges();

            connector.streamingUrl.mockImplementation((_scope, id) => of('blob:x/' + id));
            shell.retry();
            fixture.detectChanges();

            expect(shell.event?.edit).toBe(true);
        });

        it('takes a player\'s own heading, and offers the file in a tab as well as Download', () => {
            open([file('cat.png')]);

            shell.fail('Its format or codec is not supported here.', { title: "This browser can't play this file (MKV)", offersTab: true });
            fixture.detectChanges();

            expect(text('viewer-state-title')).toBe("This browser can't play this file (MKV)");
            expect(el('viewer-state-download')).not.toBeNull();
            expect(el('viewer-state-open-tab')).not.toBeNull();
        });

        // A link that failed fails again in a tab.
        it('offers no tab for an error another player could not fix', () => {
            open([file('cat.png')]);

            shell.fail('A network error stopped the download.', { title: 'The file stopped loading' });
            fixture.detectChanges();

            expect(el('viewer-state-download')).not.toBeNull();
            expect(el('viewer-state-open-tab')).toBeNull();
        });

        it('offers no tab for a format a tab would only download', () => {
            open([file('cat.png')]);
            (shell as any).event = { ...shell.event, key: 'pics/clip.mkv', name: 'clip.mkv' };

            shell.fail('Its format or codec is not supported here.', { offersTab: true });
            fixture.detectChanges();

            expect(el('viewer-state-download')).not.toBeNull();
            expect(el('viewer-state-open-tab')).toBeNull();
        });

        // With no link of its own to hand a tab, the file would meet the same browser there.
        it('offers no tab where the connection has no link to give one', () => {
            connector.itemCapabilities.mockReturnValue({ share: false });
            open([file('cat.png')]);

            shell.fail('Its format or codec is not supported here.', { offersTab: true });
            fixture.detectChanges();

            expect(el('viewer-state-open-tab')).toBeNull();
        });

        // Where no link can authenticate, the file is read whole: progress under the
        // spinner, then an object URL of its own, released with the content.
        it('reads a file that cannot stream whole, showing how much has arrived', async () => {
            connector.streamingUrl.mockReturnValue(of(undefined));
            const body = new Subject<ReadableStream<Uint8Array>>();
            connector.downloadStream.mockReturnValue(body);
            open([file('cat.png', { size: 4 })]);
            const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4])];
            body.next(new ReadableStream<Uint8Array>({ pull: controller => {
                    const chunk = chunks.shift();
                    chunk ? controller.enqueue(chunk) : controller.close();
                } }));
            for (let i = 0; i < 50 && !hostedImage(); i++) {
                await new Promise(resolve => setTimeout(resolve, 5));
                fixture.detectChanges();
            }

            const url: string = hostedImage().componentInstance.url;
            expect(url).toMatch(/^blob:/);
            ref.onClose.next(undefined);
            expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
        });

        it('says a file is empty rather than reading it', () => {
            open([file('cat.png', { size: 0 })]);

            expect(el('viewer-state-empty')).not.toBeNull();
            expect(connector.streamingUrl).not.toHaveBeenCalled();
        });

        it('hosts the PDF viewer for an account connection', async () => {
            open([file('doc.pdf')]);
            await settle();

            expect(fixture.debugElement.query(debug => debug.componentInstance instanceof PdfViewerComponent))
                .not.toBeNull();
        });

        it('hosts the Office viewer for a Word document and a workbook, with the file\'s link', async () => {
            connector.streamingUrl.mockReturnValue(of('https://signed/report.docx'));
            vi.spyOn(window, 'fetch').mockReturnValue(new Promise(() => undefined));
            for (const name of ['report.docx', 'budget.xlsx', 'budget.ods']) {
                open([file(name, { size: 2048 })]);
                await settle();

                const office = fixture.debugElement.query(debug => debug.componentInstance instanceof OfficeViewerComponent);
                expect(office, name).not.toBeNull();
            }
        });

        it('offers Download for a Word document or workbook too large to read here, without reading it', () => {
            open([file('archive.xlsx', { size: OFFICE_PREVIEW_MAX_BYTES + 1 })]);

            expect(el('viewer-state-too-large')).not.toBeNull();
            expect(text('viewer-state-reason')).toContain('25 MB');
            expect(el('viewer-state-download')).not.toBeNull();
            expect(connector.streamingUrl).not.toHaveBeenCalled();
        });

        it('hosts the PDF viewer for a PDF this device holds, with no host to grant', async () => {
            types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
            const grant = vi.spyOn(TestBed.inject(PackagedOriginAccessService), 'ensureForTransferUrl');
            // The viewer fetches its blob: link, which nothing serves here; held, it stays hosted.
            vi.spyOn(window, 'fetch').mockReturnValue(new Promise(() => undefined));
            open([file('doc.pdf')]);
            await settle();

            expect(fixture.debugElement.query(debug => debug.componentInstance instanceof PdfViewerComponent))
                .not.toBeNull();
            expect(grant).not.toHaveBeenCalled();
        });

        // One PDF view everywhere: no build or connection type opens a tab or refuses it.
        describe('a PDF in every build and connection type', () => {
            const wasTarget = environment.target;

            afterEach(() => environment.target = wasTarget);

            for (const target of ['web', 'extension', 'desktop']) {
                for (const type of [ConnectionTypeEnum.cloud, ConnectionTypeEnum.local]) {
                    it(`${target}, ${type} connection: the PDF viewer, in the window, with Download`, async () => {
                        environment.target = target;
                        types.typeOf.mockReturnValue(of(type));
                        const tab = vi.spyOn(window, 'open').mockImplementation(() => undefined);
                        vi.spyOn(window, 'fetch').mockReturnValue(new Promise(() => undefined));
                        open([file('doc.pdf')]);
                        await settle();

                        expect(fixture.debugElement.query(debug => debug.componentInstance instanceof PdfViewerComponent))
                            .not.toBeNull();
                        expect(shell.state).toBeNull();
                        expect(el('viewer-download')).not.toBeNull();
                        expect(tab).not.toHaveBeenCalled();
                    });
                }
            }
        });

        // avbridge plays an AVI in every build, desktop's file:// renderer included.
        describe('an AVI in every build', () => {
            const wasTarget = environment.target;

            afterEach(() => environment.target = wasTarget);

            for (const target of ['web', 'extension', 'desktop']) {
                it(`${target}: the AVI player, not the no-preview state`, async () => {
                    environment.target = target;
                    types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
                    const present = vi.spyOn(shell as any, 'present').mockImplementation(() => {
                    });
                    open([file('clip.avi')]);
                    await settle();

                    expect(vi.mocked(present).mock.calls.map(([resolved]: any[]) => resolved.component))
                        .toEqual([LegacyVideoPlayerComponent]);
                    expect(el('viewer-state-no-preview')).toBeNull();
                });
            }
        });

        it('stops resolving a file once the window closes', () => {
            const link = new Subject<string>();
            connector.streamingUrl.mockReturnValue(link);
            open([file('cat.png')]);

            ref.onClose.next(undefined);
            link.next('blob:x/late');
            fixture.detectChanges();

            expect(hostedImage()).toBeNull();
        });

        it('releases the object URL when the window closes', () => {
            open([file('cat.png')]);

            ref.onClose.next(undefined);

            expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);

            expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x/pics/cat.png');
        });
    });

    describe('a link followed from a viewer', () => {
        const linkedFrom = () => hostedImage().componentInstance['host'] as {
            openLinked(id: string): void;
        };

        /** What each folder lists: the window opens a link from its row there. */
        beforeEach(() => {
            connector.listItems.mockImplementation((_scope, parentId: string) => of({
                rows: parentId === 'pics/sub/'
                    ? [{ ...file('c.png'), id: 'pics/sub/c.png', parentId: 'pics/sub/', size: 42 }]
                    : [file('c.png'), file('d.png'), { ...file('folder'), id: 'pics/folder/', isFolder: true }],
            }));
        });

        it('looks the file up on its own where the connector can, never paging its folder', async () => {
            connector.item.mockReturnValue(of({ ...file('c.png'), id: 'pics/far/c.png', parentId: 'pics/far/', size: 99 }));
            open([file('a.png')]);
            linkedFrom().openLinked('pics/far/c.png');
            await settle();
            expect(connector.item).toHaveBeenCalledTimes(1);
            expect(connector.item).toHaveBeenCalledWith(sd, 'pics/far/c.png');
            expect(connector.listItemsPage).not.toHaveBeenCalled();
            expect(text('viewer-name')).toBe('c.png');
            expect(text('viewer-chip-size')).toBe('99 B');
        });

        it('pages the folder where the lookup is refused, as by a backend without it', async () => {
            connector.item.mockReturnValue(throwError(() => new UnsupportedOnTarget('describeObject', 'web')));
            open([file('a.png')]);
            linkedFrom().openLinked('pics/sub/c.png');
            await settle();
            expect(connector.listItemsPage).toHaveBeenCalledWith(sd, 'pics/sub/', undefined);
            expect(text('viewer-chip-size')).toBe('42 B');
        });

        it('opens a sibling it was opened with from that row, asking the folder nothing', async () => {
            open([file('a.png'), file('d.png', { size: 7 })]);
            connector.listItems.mockClear();
            linkedFrom().openLinked('pics/d.png');
            await settle();
            expect(text('viewer-name')).toBe('d.png');
            expect(text('viewer-chip-size')).toBe('7 B');
            expect(connector.listItems).not.toHaveBeenCalled();
        });

        // `d.png/` names a folder beside the file d.png, never the file.
        it('asks the connector for a slashed link with its slash, never opening a file of that name', async () => {
            const toast = vi.spyOn(TestBed.inject(MessageService), 'add').mockImplementation(() => undefined);
            connector.item.mockReturnValue(of({ ...file('d.png'), id: 'pics/d.png/', isFolder: true }));
            open([file('a.png'), file('d.png')]);
            linkedFrom().openLinked('pics/d.png/');
            await settle();
            expect(connector.item).toHaveBeenCalledTimes(1);
            expect(connector.item).toHaveBeenCalledWith(sd, 'pics/d.png/');
            expect(text('viewer-name')).toBe('a.png');
            expect(vi.mocked(toast).mock.calls.map(([message]) => message.detail ?? message.summary).join(' | '))
                .toContain('is a folder');
        });

        it('says nothing of a failed lookup once the reader has moved on', async () => {
            const toast = vi.spyOn(TestBed.inject(MessageService), 'add').mockImplementation(() => undefined);
            const listing = new Subject<any>();
            connector.listItems.mockReturnValue(listing);
            open([file('a.png'), file('b.png')]);
            linkedFrom().openLinked('pics/far/x.png');
            await shell.next();
            await settle();
            listing.error(new Error('timeout'));
            await settle();
            expect(text('viewer-name')).toBe('b.png');
            expect(toast).not.toHaveBeenCalled();
        });

        it('says when a link names nothing, or a folder, and stays where it is', async () => {
            const toast = vi.spyOn(TestBed.inject(MessageService), 'add').mockImplementation(() => undefined);
            open([file('a.png')]);
            linkedFrom().openLinked('pics/missing.png');
            linkedFrom().openLinked('pics/folder');
            await settle();
            expect(text('viewer-name')).toBe('a.png');
            expect(el('viewer-back')).toBeNull();
            expect(vi.mocked(toast).mock.calls.map(([message]) => message.detail ?? message.summary).join(' | '))
                .toContain("missing.png wasn't found");
            expect(vi.mocked(toast).mock.calls.map(([message]) => message.detail ?? message.summary).join(' | '))
                .toContain('folder is a folder');
        });

        it('shows the linked file alone, from the row its folder lists, with Back to the file it came from', async () => {
            open([file('a.png'), file('b.png')], 1);
            linkedFrom().openLinked('pics/sub/c.png');
            await settle();
            expect(connector.listItems).toHaveBeenCalledWith(sd, 'pics/sub/');
            expect(text('viewer-name')).toBe('c.png');
            // The listed row's size: the editor reads the file with its revision.
            expect(text('viewer-chip-size')).toBe('42 B');
            expect(el('viewer-next')).toBeNull();
            expect(el('viewer-back').getAttribute('aria-label')).toBe('Back to b.png');

            el('viewer-back').click();
            await settle();
            expect(text('viewer-name')).toBe('b.png');
            expect(el('viewer-back')).toBeNull();
            expect(el('viewer-previous')).not.toBeNull();
        });

        it('forgets the way back once a view opens a file of its own', async () => {
            open([file('a.png')]);
            linkedFrom().openLinked('pics/c.png');
            await settle();
            open([file('d.png')]);
            await settle();
            expect(el('viewer-back')).toBeNull();
        });

        it('ignores a link from a viewer the window has already replaced', async () => {
            open([file('a.png'), file('b.png')]);
            const stale = linkedFrom();
            await shell.next();
            await settle();
            stale.openLinked('pics/c.png');
            await settle();
            expect(text('viewer-name')).toBe('b.png');
        });
    });

    describe('a file no viewer here shows', () => {
        /** What the window handed its content area, without creating the editor. */
        const presented = () => {
            const present = vi.spyOn(shell as any, 'present').mockImplementation(() => {
            });
            return () => vi.mocked(present).mock.calls.map(([resolved]) => resolved);
        };
        const editorEvents = (calls: () => any[]) => calls().filter(r => r.component === TextEditorComponent).map(r => r.data.event);
        const until = async (done: () => boolean) => {
            for (let i = 0; i < 100 && !done(); i++) {
                await new Promise(resolve => setTimeout(resolve, 5));
            }
            fixture.detectChanges();
        };

        it('shows the no-preview state for a kind with no viewer, without reading it', () => {
            open([file('plan-2026.pptx', { size: 2048, lastModified: '2026-10-01T10:00:00Z' })]);

            expect(el('viewer-state-no-preview')).not.toBeNull();
            expect(text('viewer-state-reason')).toContain('Presentation');
            expect(text('viewer-state-reason'))
                .toContain('application/vnd.openxmlformats-officedocument.presentationml.presentation');
            expect(text('viewer-state-modified')).toContain('2026');
            expect(el('viewer-state-download')).not.toBeNull();
            expect(el('viewer-state-open-as-text')).not.toBeNull();
            expect(connector.readHead).not.toHaveBeenCalled();
            expect(connector.streamingUrl).not.toHaveBeenCalled();
        });

        // The menu's Edit reaches the window too: edit must not turn a font into an editor.
        it('shows it even when the menu asked to edit', () => {
            requests.next({ storageDescriptor: sd, items: [file('brand.ttf', { size: 9 })], index: 0, edit: true });
            fixture.detectChanges();
            expect(el('viewer-state-no-preview')).not.toBeNull();
        });

        it('opens it as text, read-only for good, on Open as text', () => {
            open([file('contract.doc', { size: 9 })]);
            const calls = presented();
            shell.openAsText();

            const [event] = editorEvents(calls);
            expect(event.readOnlyReason).toContain("isn't text");
            expect(event.edit).toBe(false);
            expect(shell.readOnly).toBe(true);
            expect(shell.state).toBeNull();
        });

        it('opens an SVG\'s source from the image viewer, read-only with the viewer\'s reason', () => {
            open([file('logo.svg', { size: 9 })]);
            const calls = presented();
            hostedImage().componentInstance.viewSource();

            const [event] = editorEvents(calls);
            expect(event.readOnlyReason).toBe(SVG_SOURCE_REASON);
            expect(event.extension).toBe('svg');
            expect(event.edit).toBe(false);
        });

        it('reads the head of a file the table does not know, and shows the state when it is binary', async () => {
            connector.readHead.mockReturnValue(of(new Blob([new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x00])])));
            open([file('tool', { extension: '', size: 70 })]);
            await until(() => !!shell.state);

            expect(connector.readHead).toHaveBeenCalledWith(sd, 'pics/tool', 8192);
            expect(el('viewer-state-no-preview')).not.toBeNull();
            expect(text('viewer-state-reason')).toContain('Binary file');
        });

        it('opens a sniffed file in the editor when its head is text', async () => {
            connector.readHead.mockReturnValue(of(new Blob(['#!/bin/sh\necho hi\n'])));
            const calls = presented();
            open([file('run', { extension: '', size: 18 })]);
            await until(() => editorEvents(calls).length > 0);

            const [event] = editorEvents(calls);
            expect(event.checkLoaded).toBeUndefined();
            expect(shell.state).toBeNull();
        });

        // An unread head is not binary; the editor checks what it loads before it offers an edit.
        it('opens the editor, told to check what it loads, when the head cannot be read', () => {
            connector.readHead.mockReturnValue(throwError(() => new Error('CORS')));
            const calls = presented();
            open([file('notes', { extension: '', size: 5 })]);

            expect(editorEvents(calls)[0].checkLoaded).toBe(true);
        });

        // Reading the start of a download would fetch a whole blob, or an LFS object, to look at it.
        it('never reads the download stream where the connector has no ranged read', () => {
            delete (connector as any).readHead;
            const calls = presented();
            open([file('notes', { extension: '', size: 5 })]);

            expect(connector.downloadStream).not.toHaveBeenCalled();
            expect(editorEvents(calls)[0].checkLoaded).toBe(true);
        });

        it('opens an empty file of no known type in the editor, to be written', () => {
            const calls = presented();
            open([file('.keep', { extension: '', size: 0 })]);
            expect(connector.readHead).not.toHaveBeenCalled();
            expect(editorEvents(calls).length).toBe(1);
        });

        it('drops the head read of a file left before it resolved', () => {
            const head = new Subject<Blob>();
            connector.readHead.mockReturnValue(head);
            open([file('tool', { extension: '', size: 70 }), file('cat.png')]);
            void shell.next();
            fixture.detectChanges();

            expect(head.observed).toBe(false);
            expect(hostedImage()).not.toBeNull();
        });

        // It arrives with the archive's name and the inner file's extension: the log is shown.
        it('shows a lone .gz as the file inside, not as an archive', () => {
            connector.viewAs.mockReturnValue({ id: 'pics/app.log.gz!/app.log', extension: 'log' });
            const calls = presented();
            open([file('app.log.gz', { size: 40 })]);

            expect(shell.state).toBeNull();
            expect(editorEvents(calls).map(event => event.key)).toEqual(['pics/app.log.gz!/app.log']);
        });

        it('labels a file with no extension as a file', () => {
            connector.readHead.mockReturnValue(new Subject<Blob>());
            open([file('tool', { extension: '', size: 70 })]);
            expect(text('viewer-chip-type')).toBe('FILE');
        });
    });

    describe('another file', () => {
        const files = [file('a.png'), file('b.png'), file('c.png')];

        it('swaps the content in place when a second request arrives', () => {
            open([file('a.png')]);
            open([file('b.png')]);

            expect(text('viewer-name')).toBe('b.png');
            expect(hostedImage().componentInstance.url).toBe('blob:x/pics/b.png');
            expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
            expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x/pics/a.png');
            expect(dialogService.open).not.toHaveBeenCalled();
        });

        it('steps its header and arrows aside while the viewer reads, and not for the next file', async () => {
            open(files, 1);
            const host = hostedImage().injector.get(ViewerHost);
            const header = () => fixture.nativeElement.querySelector('.viewer-header') as HTMLElement;

            host.setImmersive(true);
            fixture.detectChanges();
            expect(el('viewer-shell')!.classList).toContain('viewer-immersive');
            expect(getComputedStyle(header()).display).toBe('none');
            // Unseen but still there: the content keeps its width, so nothing in it re-fits.
            expect(getComputedStyle(el('viewer-next')!).visibility).toBe('hidden');
            expect(getComputedStyle(el('viewer-next')!).display).not.toBe('none');
            // The window's own way out, which the viewer cannot take away.
            expect(el('viewer-immersive-close')).not.toBeNull();

            await shell.next();
            await settle();
            expect(el('viewer-shell')!.classList).not.toContain('viewer-immersive');
            // The file that was left can no longer hide anything.
            host.setImmersive(true);
            fixture.detectChanges();
            expect(el('viewer-shell')!.classList).not.toContain('viewer-immersive');
            expect(getComputedStyle(header()).display).not.toBe('none');
        });

        it('follows a save of a file it holds, also after stepping away and back', async () => {
            open([file('a.png', { size: 19 }), file('b.png', { size: 7 })]);
            fixture.detectChanges();
            expect(text('viewer-chip-size')).toBe('19 B');

            TestBed.inject(TextEditorChanges).saved(sd as any, 'pics/a.png', 'pics/', file('a.png', { size: 36 }));
            fixture.detectChanges();
            expect(text('viewer-chip-size')).toBe('36 B');

            await shell.next();
            await settle();
            expect(text('viewer-chip-size')).toBe('7 B');
            await shell.previous();
            await settle();
            expect(text('viewer-chip-size')).toBe('36 B');
        });

        it('closes from its own button while the viewer reads full screen', async () => {
            open(files, 1);
            hostedImage().injector.get(ViewerHost).setImmersive(true);
            fixture.detectChanges();

            el('viewer-immersive-close')!.click();
            await settle();

            expect(ref.close).toHaveBeenCalledTimes(1);
        });

        it('has no arrows for a single file', () => {
            open([file('a.png')]);

            expect(el('viewer-next')).toBeNull();
            expect(el('viewer-previous')).toBeNull();
        });

        it('moves with the arrows, and stops at either end', async () => {
            open(files, 1);
            expect(text('viewer-position')).toBe('2 of 3');

            el('viewer-next')!.click();
            await settle();
            expect(text('viewer-name')).toBe('c.png');
            expect((el('viewer-next') as HTMLButtonElement).disabled).toBe(true);

            key('ArrowLeft');
            await settle();
            key('ArrowLeft');
            await settle();
            expect(text('viewer-name')).toBe('a.png');
            expect((el('viewer-previous') as HTMLButtonElement).disabled).toBe(true);
        });

        it('leaves arrows to a rendered file the reader is scrolling', async () => {
            open(files, 1);
            const preview = document.createElement('article');
            preview.setAttribute('data-owns-arrows', '');
            fixture.nativeElement.appendChild(preview);

            key('ArrowRight', preview);
            await settle();

            expect(text('viewer-name')).toBe('b.png');
        });

        it('leaves arrows typed into a field alone', async () => {
            open(files, 1);
            const input = document.createElement('textarea');
            fixture.nativeElement.appendChild(input);

            key('ArrowRight', input);
            await settle();

            expect(text('viewer-name')).toBe('b.png');
        });

        it('leaves keys alone while something is open over it', async () => {
            open(files, 1);
            const above = document.createElement('div');
            above.className = 'p-dialog';
            document.body.appendChild(above);

            key('ArrowRight');
            key('Escape');
            await settle();
            above.remove();

            expect(text('viewer-name')).toBe('b.png');
            expect(ref.close).not.toHaveBeenCalled();
        });

        // The image viewer's + and − come through the window's one listener and its gate.
        // The editor's Ctrl+S comes through the window's one listener and gate.
        describe('Ctrl+S for a viewer that saves', () => {
            let onSaveKey: Mock;
            const save = (init: KeyboardEventInit = {}) => {
                const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true, ...init });
                document.body.dispatchEvent(event);
                return event;
            };

            beforeEach(() => {
                open(files, 1);
                onSaveKey = vi.fn().mockReturnValue(true);
                hostedImage().componentInstance.onSaveKey = onSaveKey;
            });

            it('hands Ctrl+S and Cmd+S to the viewer, and marks the key handled when it saves', () => {
                expect(save().defaultPrevented).toBe(true);
                expect(save({ ctrlKey: false, metaKey: true }).defaultPrevented).toBe(true);
                expect(onSaveKey).toHaveBeenCalledTimes(2);
            });

            it('lets the browser have a key the viewer did not take', () => {
                onSaveKey.mockReturnValue(false);
                expect(save().defaultPrevented).toBe(false);
            });

            it('hands on nothing with Shift or Alt held, already taken, or while something is open over it', () => {
                save({ shiftKey: true, key: 'S' });
                save({ altKey: true });
                const taken = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
                taken.preventDefault();
                document.body.dispatchEvent(taken);
                const above = document.createElement('div');
                above.className = 'p-dialog';
                document.body.appendChild(above);
                save();
                above.remove();
                expect(onSaveKey).not.toHaveBeenCalled();
            });
        });

        describe('keys of the viewer\'s own', () => {
            let onViewerKey: MockInstance;

            beforeEach(() => {
                open(files, 1);
                onViewerKey = vi.spyOn(hostedImage().componentInstance, 'onViewerKey').mockReturnValue(true);
            });

            it('passes a key the window does not take to the viewer, and marks it handled', () => {
                const event = new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true });
                document.body.dispatchEvent(event);

                expect(onViewerKey).toHaveBeenCalledTimes(1);

                expect(onViewerKey).toHaveBeenCalledWith(event);
                expect(event.defaultPrevented).toBe(true);
            });

            it('keeps ←/→ and Esc for itself', () => {
                key('Escape');
                expect(onViewerKey).not.toHaveBeenCalled();
            });

            it('passes nothing typed into a field, with a modifier, or while something is open over it', () => {
                const input = document.createElement('input');
                fixture.nativeElement.appendChild(input);
                key('+', input);
                document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '+', ctrlKey: true, bubbles: true }));
                const above = document.createElement('div');
                above.className = 'p-dialog';
                document.body.appendChild(above);
                key('+');
                above.remove();

                expect(onViewerKey).not.toHaveBeenCalled();
            });
        });

        it('drops a file left before it resolved', () => {
            const slow = new Subject<string>();
            connector.streamingUrl.mockReturnValueOnce(slow).mockReturnValueOnce(of('blob:x/b'));
            open(files, 0);

            void shell.next();
            return fixture.whenStable().then(() => {
                slow.next('blob:x/a');
                fixture.detectChanges();
                expect(hostedImage().componentInstance.url).toBe('blob:x/b');
            });
        });
    });

    describe('closing', () => {
        it('closes on Esc', async () => {
            open([file('a.png')]);

            key('Escape');
            await settle();
            expect(ref.close).toHaveBeenCalledTimes(1);
        });

        it('closes on its close button, once however often it is asked', async () => {
            open([file('a.png')]);

            el('viewer-close')!.click();
            key('Escape');
            await settle();
            expect(ref.close).toHaveBeenCalledTimes(1);
        });

        it('stays open, on the same file, when the viewer holds work it may not drop', async () => {
            open([file('a.png'), file('b.png')]);
            const guard: LeaveGuard = { canLeave: () => Promise.resolve(false) };
            (shell as any).contentRef = { instance: guard };

            key('Escape');
            await shell.next();
            await settle();

            expect(ref.close).not.toHaveBeenCalled();
            expect(text('viewer-name')).toBe('a.png');
        });
    });

    describe('actions', () => {
        beforeEach(() => { open([file('a.png', { permission: 'FULL', size: 7 })]); });

        it('downloads the file under its own name', () => {
            el('viewer-download')!.click();
            expect(downloader.download).toHaveBeenCalledTimes(1);
            expect(downloader.download).toHaveBeenCalledWith({ storageDescriptor: sd, key: 'pics/a.png', name: 'a.png', size: 7 });
        });

        it('copies a link to the file', () => {
            el('viewer-copy-link')!.click();
            expect(sharer.open).toHaveBeenCalledTimes(1);
            expect(sharer.open).toHaveBeenCalledWith(sd, [expect.objectContaining({ id: 'pics/a.png' })]);
        });

        // The button shows only where it will work, so nobody learns from a toast that it cannot.
        describe('Open in new tab', () => {
            const wasTarget = environment.target;
            const tabButton = (name: string, id = 'pics/' + name): HTMLElement | null => {
                (shell as any).event = { storageDescriptor: sd, key: id, name, extension: '', mode: 'byExtension' };
                fixture.detectChanges();
                return el('viewer-open-tab');
            };

            afterEach(() => environment.target = wasTarget);

            for (const target of ['web', 'extension', 'desktop']) {
                it(`${target}: only for a file a tab can show`, () => {
                    environment.target = target;
                    for (const name of ['a.png', 'doc.pdf', 'notes.txt', 'clip.mp4']) {
                        expect(tabButton(name), name).not.toBeNull();
                    }
                    for (const name of ['page.html', 'logo.svg', 'main.ts', 'plan.docx', 'README']) {
                        expect(tabButton(name), name).toBeNull();
                    }
                });
            }

            it('is offered for a file inside an archive in a browser, and not in the desktop app', () => {
                expect(tabButton('a.png', 'pics/b.zip!/a.png')).not.toBeNull();
                environment.target = 'desktop';
                expect(tabButton('a.png', 'pics/b.zip!/a.png')).toBeNull();
            });

            it('is not offered in the desktop app by a connector that signs no link', () => {
                environment.target = 'desktop';
                (connector as any).tabUrl = undefined;
                (connector as any).streamingUrl = undefined;
                expect(tabButton('a.png')).toBeNull();
            });

            it('says "browser" in the desktop app, which has no tabs', () => {
                expect(tabButton('a.png')!.getAttribute('aria-label')).toBe('Open in new tab');
                environment.target = 'desktop';
                expect(tabButton('a.png')!.getAttribute('aria-label')).toBe('Open in browser');
            });
        });

        describe('Open with default app', () => {
            const show = (key: string, name: string) => {
                (shell as any).event = { storageDescriptor: sd, key, name, extension: '', mode: 'byExtension' };
                fixture.detectChanges();
            };

            it('is not there in a build that cannot start a program', () => {
                expect(el('viewer-default-app')).toBeNull();
            });

            it('hands over the file, inside an archive too', () => {
                (downloader as any).opensWithDefaultApp = true;
                show('pics/b.zip!/a.png', 'a.png');
                el('viewer-default-app')!.click();
                expect(downloader.openWithDefaultApp).toHaveBeenCalledWith(
                    expect.objectContaining({ storageDescriptor: sd, key: 'pics/b.zip!/a.png', name: 'a.png' }), expect.any(Function));
            });

            it('names the file inside a lone .gz, not the .gz', () => {
                (downloader as any).opensWithDefaultApp = true;
                show('app.log.gz!/app.log', 'app.log.gz');
                el('viewer-default-app')!.click();
                expect(vi.mocked(downloader.openWithDefaultApp).mock.lastCall[0].name).toBe('app.log');
            });

            it('is left out for a type that could run', () => {
                (downloader as any).opensWithDefaultApp = true;
                for (const name of ['setup.exe', 'page.html', 'run.bat', 'table.csv', 'README']) {
                    show(name, name);
                    expect(el('viewer-default-app'), name).toBeNull();
                }
            });
        });

        it('opens Properties over the window', () => {
            el('viewer-properties')!.click();
            expect(dialogService.open).toHaveBeenCalledTimes(1);
            expect(dialogService.open).toHaveBeenCalledWith(ObjectPropertiesComponent, expect.objectContaining({
                data: { event: { storageDescriptor: sd, key: 'pics/a.png', permission: 'FULL', name: 'a.png', displayPath: 'pics/a.png' } },
            }));
        });

        it('maximizes through the dialog itself, and reads its state back', () => {
            el('viewer-maximize')!.click();
            expect(maximize).toHaveBeenCalledTimes(1);
            expect(shell.maximized).toBe(true);
        });

        it('leaves the button as it was when the dialog is not there to ask', () => {
            dialogService.getInstance.mockReturnValue(undefined as any);
            el('viewer-maximize')!.click();
            expect(shell.maximized).toBe(false);
        });

        // The tab is opened at the click: one opened once the link arrived would be blocked.
        it('opens a tab at the click and sends it to the file, cut off from the app', () => {
            const tab = { opener: window, location: { href: '' }, closed: false, close: vi.fn() };
            const link = new Subject<string>();
            connector.streamingUrl.mockReturnValue(link);
            const openTab = vi.spyOn(window, 'open').mockReturnValue(tab as any);

            el('viewer-open-tab')!.click();
            expect(openTab).toHaveBeenCalledTimes(1);
            expect(openTab).toHaveBeenCalledWith('', '_blank');

            link.next('https://signed/a.png');
            expect(tab.location.href).toBe('https://signed/a.png');
            expect(tab.opener).toBeNull();
        });

        // A toast, not the error state: an editor with unsaved changes would go with the content.
        it('closes the tab again and says so when the link cannot be made, keeping the file', () => {
            const tab = { opener: window, location: { href: '' }, closed: false, close: vi.fn() };
            connector.streamingUrl.mockReturnValue(of(undefined));
            connector.downloadStream.mockReturnValue(throwError(() => new Error('nope')));
            vi.spyOn(window, 'open').mockReturnValue(tab as any);
            const toast = vi.spyOn(TestBed.inject(MessageService), 'add').mockImplementation(() => undefined);

            el('viewer-open-tab')!.click();
            fixture.detectChanges();

            expect(tab.close).toHaveBeenCalled();
            expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
            expect(el('viewer-state-error')).toBeNull();
            expect(hostedImage()).not.toBeNull();
        });

        // The desktop app refuses a blank tab and opens a real link in the system browser.
        it('hands the link itself to window.open when no blank tab opens', () => {
            connector.streamingUrl.mockReturnValue(of('https://signed/a.png'));
            const openTab = vi.spyOn(window, 'open').mockReturnValue(null);

            el('viewer-open-tab')!.click();

            expect(vi.mocked(openTab).mock.calls).toEqual([['', '_blank'], ['https://signed/a.png', '_blank', 'noopener']]);
        });

        it('says so rather than reading a file for the system browser, which cannot open an object URL', () => {
            const wasTarget = environment.target;
            environment.target = 'desktop';
            try {
                connector.streamingUrl.mockReturnValue(of(undefined));
                connector.downloadStream.mockClear();
                const openTab = vi.spyOn(window, 'open').mockReturnValue(null);
                const toast = vi.spyOn(TestBed.inject(MessageService), 'add').mockImplementation(() => undefined);

                el('viewer-open-tab')!.click();

                expect(toast).toHaveBeenCalledTimes(1);
                expect(vi.mocked(openTab).mock.calls).toEqual([['', '_blank']]);
                expect(connector.downloadStream).not.toHaveBeenCalled();
            } finally {
                environment.target = wasTarget;
            }
        });

        // An object URL has the app's own origin: a page or an SVG opened there would run its
        // scripts as the signed-in user.
        describe('a file no plain link reaches', () => {
            // The shown file alone decides; a text file's editor is more than this module declares.
            const show = (name: string) => {
                (shell as any).event = { storageDescriptor: sd, key: 'pics/site.zip!/' + name, name, extension: '', mode: 'byExtension' };
            };
            let tab: { opener: unknown; location: { href: string }; closed: boolean; close: ReturnType<typeof vi.fn> };
            let toast: MockInstance;

            beforeEach(() => {
                tab = { opener: window, location: { href: '' }, closed: false, close: vi.fn() };
                connector.tabUrl.mockReturnValue(of(undefined));
                connector.streamingUrl.mockReturnValue(of(undefined));
                connector.downloadStream.mockImplementation(() => of(new Blob(['<script>1</script>']).stream()));
                vi.spyOn(window, 'open').mockReturnValue(tab as any);
                toast = vi.spyOn(TestBed.inject(MessageService), 'add').mockImplementation(() => undefined);
            });

            for (const name of ['report.html', 'logo.svg', 'page.xhtml', 'feed.xml', 'README']) {
                it(`never opens ${name} in a tab, and points at Download`, () => {
                    show(name);
                    connector.downloadStream.mockClear();
                    connector.mediaUrl.mockClear();

                    shell.openInNewTab();

                    expect(window.open).not.toHaveBeenCalled();
                    expect(tab.location.href).toBe('');
                    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
                        severity: 'info', summary: expect.stringContaining('Download it instead') }));
                    expect(connector.downloadStream).not.toHaveBeenCalled();
                    expect(connector.mediaUrl).not.toHaveBeenCalled();
                });
            }

            it('opens a passive one typed by its name, whatever it holds', async () => {
                const typed = vi.spyOn(URL, 'createObjectURL');
                vi.spyOn(navigator, 'userActivation', 'get').mockReturnValue({ isActive: true, hasBeenActive: true } as UserActivation);
                show('notes.txt');

                shell.openInNewTab();
                await vi.waitFor(() => expect(tab.location.href).toMatch(/^blob:/));

                const blob = vi.mocked(typed).mock.lastCall[0] as Blob;
                expect(blob.type).toBe('text/plain; charset=utf-8');
                expect(await blob.text()).toBe('<script>1</script>');
                expect(tab.opener).toBeNull();
            });
        });

        // The browser's own "Open image in new tab" goes to whatever the <img> was given.
        it('draws an SVG it read whole from a data URL, which has no origin to run on', async () => {
            connector.streamingUrl.mockReturnValue(of(undefined));
            connector.downloadStream.mockReturnValue(of(new Blob(['<svg/>']).stream()));
            open([file('logo.svg')]);
            await vi.waitFor(() => {
                fixture.detectChanges();
                expect(hostedImage()?.componentInstance.url).toBe('data:image/svg+xml;base64,' + btoa('<svg/>'));
            });
        });

        // The viewer's own link is an attachment on web and downloaded the file.
        it('sends the tab to the connector\'s tab link where it has one', () => {
            const tab = { opener: window, location: { href: '' }, closed: false, close: vi.fn() };
            connector.tabUrl.mockReturnValue(of('https://signed/tab/a.png'));
            connector.streamingUrl.mockReturnValue(of('https://signed/view/a.png'));
            vi.spyOn(window, 'open').mockReturnValue(tab as any);

            el('viewer-open-tab')!.click();

            expect(tab.location.href).toBe('https://signed/tab/a.png');
        });

        it('sends the tab to the streaming link where there is one, without reading the file', () => {
            const tab = { opener: window, location: { href: '' }, closed: false, close: vi.fn() };
            connector.streamingUrl.mockReturnValue(of('https://signed/view/a.png'));
            connector.mediaUrl.mockClear();
            vi.spyOn(window, 'open').mockReturnValue(tab as any);

            el('viewer-open-tab')!.click();

            expect(tab.location.href).toBe('https://signed/view/a.png');
            expect(connector.mediaUrl).not.toHaveBeenCalled();
        });
    });


    describe('History', () => {
        let store: BucketVersioningStore;
        // The owner: a share's recipient sees History only where the share gives it.
        const owned = { ...sd, ownsConnection: true };
        const openOwned = (items: ExplorerItem[]) => {
            requests.next({ storageDescriptor: owned, items, index: 0 });
            fixture.detectChanges();
        };
        const older: VersionToShow = {
            version: { key: 'pics/cat.png', versionId: 'v1', latest: false, deleteMarker: false, size: 3 },
            scope: { ...owned, version: { key: 'pics/cat.png', versionId: 'v1', label: 'Older version' } },
            item: file('cat.png', { size: 3, permission: 'READ' }),
        };
        const pair: ComparePair = {
            left: { scope: older.scope, item: older.item, versionId: 'v1', label: 'older' },
            right: { scope: owned, item: file('cat.png'), label: 'current' },
        };

        beforeEach(() => {
            store = TestBed.inject(BucketVersioningStore);
            vi.spyOn(store, 'peek').mockReturnValue('ON');
            connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, history: true });
            vi.spyOn(FileDiffComponent.prototype, 'ngOnInit').mockImplementation(() => undefined);
        });

        it('offers History on a file in a bucket that keeps versions, and lists nothing until it is pressed', () => {
            openOwned([file('cat.png')]);

            expect(el('viewer-history')).not.toBeNull();
            expect(shell.history).toBeNull();
            expect(connector.listVersions).not.toHaveBeenCalled();

            el('viewer-history')!.click();
            expect(shell.history).toEqual({ scope: owned, item: expect.objectContaining({ id: 'pics/cat.png' }) });
        });

        it('offers no History where the bucket never kept versions, or on a version opened from Version history', () => {
            vi.mocked(store.peek).mockReturnValue('NEVER_ON');
            openOwned([file('cat.png')]);
            expect(el('viewer-history')).toBeNull();

            vi.mocked(store.peek).mockReturnValue('ON');
            requests.next({ storageDescriptor: older.scope, items: [older.item], index: 0 });
            fixture.detectChanges();
            expect(el('viewer-history')).toBeNull();
        });

        it('shows an older version in place of the file, read-only, and the file again on the way back', async () => {
            openOwned([file('cat.png')]);
            await shell.toggleHistory();

            await shell.showVersion(older);
            fixture.detectChanges();

            expect(shell.event?.storageDescriptor.version?.versionId).toBe('v1');
            expect(shell.readOnlyLabel).toBe('Older version · read-only');
            expect(el('viewer-select-compare')).toBeNull();

            await shell.showVersion(null);
            expect(shell.event?.storageDescriptor.version).toBeUndefined();
            expect(shell.readOnlyLabel).toBe('Read-only');
        });

        it('offers no link or properties while an older version is shown: both are of the file as it is now', async () => {
            openOwned([file('cat.png')]);
            await shell.toggleHistory();
            const before = { share: shell.canShare, properties: shell.canShowProperties };

            await shell.showVersion(older);

            expect(shell.canShare).toBe(false);
            expect(shell.canShowProperties).toBe(false);
            await shell.showVersion(null);
            expect({ share: shell.canShare, properties: shell.canShowProperties }).toEqual(before);
        });

        it('downloads the version shown, not the file as it is now', async () => {
            openOwned([file('cat.png', { size: 9 })]);
            await shell.toggleHistory();
            await shell.showVersion(older);

            shell.download();

            expect(downloader.download).toHaveBeenCalledWith(expect.objectContaining({ storageDescriptor: older.scope, size: 3 }));
        });

        it('compares two versions in the diff, without its own header, and Esc goes back to the version', async () => {
            openOwned([file('cat.png')]);
            await shell.toggleHistory();
            await shell.showCompare(pair);
            fixture.detectChanges();
            // Set after the pass: the view query would put the real bar's (absent here) back.
            const setMode = vi.fn();
            (shell as any).historyBar = { setMode, step: vi.fn() };
            const diff = fixture.debugElement.query(debug => debug.componentInstance instanceof FileDiffComponent);
            expect(diff).not.toBeNull();
            expect((diff.componentInstance as FileDiffComponent).embedded).toBe(true);
            expect(el('viewer-download')).toBeNull();

            key('Escape');
            expect(setMode).toHaveBeenCalledWith('view');
            expect(ref.close).not.toHaveBeenCalled();
        });

        it('steps versions with [ and ] outside a field or the editor', async () => {
            openOwned([file('cat.png')]);
            await shell.toggleHistory();
            const step = vi.fn();
            (shell as any).historyBar = { setMode: vi.fn(), step };

            key('[');
            key(']');
            const input = document.createElement('input');
            document.body.appendChild(input);
            key('[', input);
            input.remove();

            expect(step.mock.calls).toEqual([[1], [-1]]);
        });

        it('closes the bar and shows the next file as it is now', async () => {
            openOwned([file('cat.png'), file('dog.png')]);
            await shell.toggleHistory();
            await shell.showVersion(older);

            await shell.next();

            expect(shell.history).toBeNull();
            expect(shell.shownVersion).toBeNull();
            expect(shell.event?.storageDescriptor.version).toBeUndefined();
        });
    });
});
