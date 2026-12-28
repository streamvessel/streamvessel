import { ComponentFixture, TestBed } from '@angular/core/testing';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { ButtonModule } from 'primeng/button';
import { NgxFilesizeModule } from 'ngx-filesize';
import { Observable, of, Subject } from 'rxjs';
import { Mock, MockedObject } from 'vitest';
import { spyObj } from '../../../../../../testing/spy-obj';
import { AppMessagesService } from '../../../../../service/app-messages.service';
import { ConnectionScope } from '../../../common/connection-scope';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { fakeConnector } from '../../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../../connectors/testing/fake-registry';
import { FileDownloaderService } from '../../file-downloader/file-downloader.service';
import { ObjectViewEvent } from '../ObjectViewEvent';
import { FileOpeningComponent, PROGRESS_AFTER_MS } from './file-opening.component';

describe('FileOpeningComponent', () => {
    const sd = { connectionId: 'c1', rootId: 'b', connector: 's3' } as ConnectionScope;
    const zipped = { storageDescriptor: sd, key: 'b.zip!/clip.mp4', name: 'clip.mp4', extension: 'mp4', size: 4000 } as ObjectViewEvent;

    let fixture: ComponentFixture<FileOpeningComponent>;
    let connector: ReturnType<typeof fakeConnector>;
    let downloader: MockedObject<FileDownloaderService>;
    let messages: MockedObject<AppMessagesService>;
    let body: ReadableStreamDefaultController<Uint8Array>;
    let stopped: Mock<() => void>;
    let tab: { opener: unknown; location: { href: string }; closed: boolean; close: ReturnType<typeof vi.fn> };
    let recentClick: boolean;

    const el = (testId: string) => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
    const text = (testId: string) => el(testId)?.textContent?.replace(/\s+/g, ' ').trim();
    const shown = async () => {
        await vi.waitFor(() => {
            fixture.detectChanges();
            expect(el('viewer-opening')).not.toBeNull();
        }, { timeout: PROGRESS_AFTER_MS * 5 });
    };

    beforeEach(() => {
        connector = fakeConnector();
        connector.tabUrl.mockReturnValue(of(undefined));
        connector.streamingUrl.mockReturnValue(of(undefined));
        stopped = vi.fn<() => void>();
        connector.downloadStream.mockImplementation(() => of(new ReadableStream<Uint8Array>({
            start: controller => { body = controller; },
            cancel: () => { stopped(); },
        })));
        downloader = spyObj<FileDownloaderService>('FileDownloaderService', ['openWithDefaultApp']);
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showInfo', 'showError']);
        tab = { opener: window, location: { href: '' }, closed: false, close: vi.fn() };
        recentClick = false;
        vi.spyOn(window, 'open').mockImplementation(() => tab as any);
        vi.spyOn(navigator, 'userActivation', 'get').mockImplementation(() => ({ isActive: recentClick }) as UserActivation);
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x/clip');
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

        TestBed.configureTestingModule({
            declarations: [FileOpeningComponent],
            imports: [ButtonModule, NgxFilesizeModule],
            providers: [
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: FileDownloaderService, useValue: downloader },
                { provide: AppMessagesService, useValue: messages },
                { provide: LiveAnnouncer, useValue: { announce: vi.fn() } },
            ],
        });
        fixture = TestBed.createComponent(FileOpeningComponent);
        fixture.detectChanges();
    });

    it('opens no blank tab for a file it reads, and shows how much has arrived', async () => {
        fixture.componentInstance.inTab(zipped);
        expect(window.open).not.toHaveBeenCalled();
        expect(el('viewer-opening')).toBeNull();

        await shown();
        body.enqueue(new Uint8Array(1000));
        // Drawn by the strip itself: nothing here runs change detection.
        await vi.waitFor(() => expect(text('viewer-opening-progress')).toContain('(25%)'));
        expect(text('viewer-opening-progress')).toMatch(/^1 kB of 4 kB/i);
        expect(text('viewer-opening')).toMatch(/^Preparing clip\.mp4/);
    });

    it('opens the tab by itself while the click still counts', async () => {
        recentClick = true;
        fixture.componentInstance.inTab(zipped);
        body.close();
        await vi.waitFor(() => expect(tab.location.href).toBe('blob:x/clip'));
        fixture.detectChanges();

        expect(tab.opener).toBeNull();
        expect(el('viewer-opening')).toBeNull();
    });

    it('waits for a click once the first has expired, and keeps the file if that tab is blocked', async () => {
        fixture.componentInstance.inTab(zipped);
        body.close();
        await vi.waitFor(() => {
            fixture.detectChanges();
            expect(el('viewer-opening-open')).not.toBeNull();
        });
        expect(window.open).not.toHaveBeenCalled();
        expect(TestBed.inject(LiveAnnouncer).announce).toHaveBeenCalledWith('clip.mp4 is ready to open');

        vi.mocked(window.open).mockReturnValueOnce(null);
        el('viewer-opening-open')!.click();
        fixture.detectChanges();
        expect(messages.showInfo).toHaveBeenCalledWith(expect.stringContaining('blocked'));
        expect(el('viewer-opening-open')).not.toBeNull();

        el('viewer-opening-open')!.click();
        fixture.detectChanges();
        expect(tab.location.href).toBe('blob:x/clip');
        expect(el('viewer-opening')).toBeNull();
        expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    });

    it('stops reading on Cancel, and opens nothing', async () => {
        fixture.componentInstance.inTab(zipped);
        await shown();

        el('viewer-opening-cancel')!.click();
        fixture.detectChanges();

        await vi.waitFor(() => expect(stopped).toHaveBeenCalledTimes(1));
        expect(el('viewer-opening')).toBeNull();
        expect(window.open).not.toHaveBeenCalled();
    });

    it('stops reading when the window closes, and releases a file nobody opened', async () => {
        fixture.componentInstance.inTab(zipped);
        body.close();
        await vi.waitFor(() => expect(fixture.componentInstance.opening?.url).toBe('blob:x/clip'));
        fixture.destroy();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x/clip');
    });

    it('says why a read failed, and takes the strip away', async () => {
        fixture.componentInstance.inTab(zipped);
        await shown();
        const lost = new Error('connection lost');
        body.error(lost);
        await vi.waitFor(() => expect(messages.showError).toHaveBeenCalledWith(lost, 'Failed to open the file'));
        fixture.detectChanges();
        expect(el('viewer-opening')).toBeNull();
    });

    it('closes the blank tab and reads the file when its connector turns out to have no link', async () => {
        fixture.componentInstance.inTab({ ...zipped, key: 'clip.mp4' });
        expect(window.open).toHaveBeenCalledTimes(1);
        expect(tab.close).toHaveBeenCalledTimes(1);
        expect(connector.downloadStream).toHaveBeenCalledTimes(1);
    });

    it('drops a listed size the read has passed', async () => {
        fixture.componentInstance.inTab({ ...zipped, size: 130 });
        await shown();
        body.enqueue(new Uint8Array(2000));
        await vi.waitFor(() => expect(text('viewer-opening-progress')).toMatch(/^2 kB$/i));
    });

    it('shows a copy for the default program the same way, and cancels it', async () => {
        const cancelled = vi.fn();
        let report: (bytes: number) => void;
        downloader.openWithDefaultApp.mockImplementation((_file, onProgress) => {
            report = onProgress;
            return new Observable<never>(() => cancelled);
        });
        fixture.componentInstance.inDefaultApp({ storageDescriptor: sd, key: 'clip.mp4', name: 'clip.mp4', size: 4000 });
        await shown();
        report(2000);
        await vi.waitFor(() => expect(text('viewer-opening-progress')).toContain('(50%)'));

        el('viewer-opening-cancel')!.click();
        expect(cancelled).toHaveBeenCalledTimes(1);
    });

    it('takes the strip away once the program has the file', async () => {
        const done = new Subject<never>();
        downloader.openWithDefaultApp.mockReturnValue(done);
        fixture.componentInstance.inDefaultApp({ storageDescriptor: sd, key: 'clip.mp4', name: 'clip.mp4' });
        await shown();
        done.complete();
        fixture.detectChanges();
        expect(el('viewer-opening')).toBeNull();
    });
});
