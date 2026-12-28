import { LiveAnnouncer } from '@angular/cdk/a11y';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, NgZone, OnDestroy, inject } from '@angular/core';
import { Observable, Observer, Subscription } from 'rxjs';
import { AppMessagesService } from '../../../../../service/app-messages.service';
import { desktopApp } from '../../../../../service/target';
import { revokeIfObjectUrl } from '../../../common/object-url';
import { PanelRedraw } from '../../../common/progress-panel/panel-redraw';
import { mayHaveOwnLink, tabLink, tabObjectUrl } from '../../../common/whole-file-link';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { FileDownloadEvent } from '../../file-downloader/file-downloader.component';
import { FileDownloaderService } from '../../file-downloader/file-downloader.service';
import { revokeWhenWindowCloses } from '../viewer-dialogs';
import { percentOf, ReadProgress } from '../media-load';
import { ObjectViewEvent } from '../ObjectViewEvent';

/** A file that opens sooner than this shows no progress: a strip that only flashes tells nobody anything. */
export const PROGRESS_AFTER_MS = 400;

interface Opening extends ReadProgress {
    name: string;
    /** The file read and typed, waiting for the click a tab needs. */
    url?: string;
}

/**
 * Opens the viewer's file outside the window: in a browser tab, or in the system's own program. A
 * file the app has to read or copy first shows how much has arrived in a strip under the window's
 * header, with Cancel; closing the window cancels too. One at a time: another file replaces it.
 */
@Component({
    selector: 'app-file-opening',
    templateUrl: './file-opening.component.html',
    styleUrls: ['./file-opening.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class FileOpeningComponent implements OnDestroy {
    private readonly connectors = inject(ConnectorRegistry);
    private readonly downloader = inject(FileDownloaderService);
    private readonly appMessages = inject(AppMessagesService);
    private readonly announcer = inject(LiveAnnouncer);
    private readonly zone = inject(NgZone);
    private readonly cdr = inject(ChangeDetectorRef);
    /** Readings arrive outside the zone and redraw this strip alone. */
    private readonly redraw = new PanelRedraw(this.zone, () => this.cdr.detectChanges());

    opening: Opening | null = null;
    shown = false;

    private readonly links = new Subscription();
    private work: Subscription | undefined;
    private showTimer: ReturnType<typeof setTimeout> | undefined;

    get percent(): number | undefined {
        return this.opening ? percentOf(this.opening) : undefined;
    }

    ngOnDestroy(): void {
        this.links.unsubscribe();
        this.cancel();
        this.redraw.stop();
    }

    /**
     * In a tab: the storage's own link where the file has one, else the file read here. The tab for
     * a link opens at the click, since one opened once the link arrived would be blocked.
     */
    inTab(event: ObjectViewEvent): void {
        const { storageDescriptor: scope, key } = event;
        const connector = this.connectors.for(scope);
        const tab = mayHaveOwnLink(connector, scope, key) ? window.open('', '_blank') : null;
        this.links.add(tabLink(connector, scope, key).subscribe({
            next: link => {
                if (!link) {
                    tab?.close();
                    this.readForTab(event);
                } else if (tab) {
                    this.send(tab, link);
                } else {
                    // The desktop app refuses a blank tab and hands a real link to the system browser.
                    // Security: a link the app signed for this file, opened with no handle back on the app.
                    window.open(link, '_blank', 'noopener'); // nosec
                }
            },
            // A toast, not the error state: the file on screen is still fine, and an editor's
            // unsaved changes must not go with it.
            error: err => {
                tab?.close();
                this.appMessages.showError(err, 'Failed to open the file');
            },
        }));
    }

    /** In the system's own program for its type (`FileDownloaderService.openWithDefaultApp`). */
    inDefaultApp(file: FileDownloadEvent): void {
        this.start(file.name, file.size, onRead => this.downloader.openWithDefaultApp(file, onRead),
            { complete: () => this.end() });
    }

    /** The click a tab needs once the first one has expired. */
    openReady(): void {
        const url = this.opening?.url;
        if (url && !this.openTab(url)) {
            this.appMessages.showInfo('Your browser blocked the new tab. Allow pop-ups for this page, then press Open again.');
        }
    }

    cancel(): void {
        this.work?.unsubscribe();
        revokeIfObjectUrl(this.opening?.url);
        this.end();
    }

    private readForTab({ storageDescriptor: scope, key, name, size }: ObjectViewEvent): void {
        const unsupported = () => this.appMessages.showInfo('This file cannot open in a browser tab here. Download it instead.');
        // The system browser cannot open an object URL, so there is nothing to read it for.
        if (desktopApp()) { return unsupported(); }
        this.start(name, size, onRead => tabObjectUrl(this.connectors.for(scope), scope, key, name, this.zone, onRead), {
            next: url => {
                if (!url) {
                    this.end();
                    return unsupported();
                }
                this.opening.url = url;
                // Not tried without a recent click: the browser would block it and say so.
                if (navigator.userActivation?.isActive && this.openTab(url)) { return; }
                this.show();
                void this.announcer.announce(`${name} is ready to open`);
            },
            error: err => {
                this.end();
                this.appMessages.showError(err, 'Failed to open the file');
            },
        });
    }

    private start<T>(name: string, total: number | undefined, work: (onRead: (read: number) => void) => Observable<T>,
                     outcome: Partial<Observer<T>>): void {
        this.cancel();
        const opening: Opening = { name, loaded: 0, total };
        this.opening = opening;
        this.showTimer = setTimeout(() => this.show(), PROGRESS_AFTER_MS);
        this.work = work(read => {
            opening.loaded = read;
            // A listing can understate a file: GitHub's gives an LFS pointer's size.
            if (read > opening.total) { opening.total = undefined; }
            if (this.shown) { this.redraw.request(); }
        }).subscribe(outcome);
    }

    /** Sends a new tab to an object URL and lets go of it; false where the browser blocked the tab. */
    private openTab(url: string): boolean {
        const tab = window.open('', '_blank');
        if (!tab) { return false; }
        this.send(tab, url);
        this.end();
        return true;
    }

    private send(tab: Window, link: string): void {
        // The file is the bucket's content, not ours: it gets no handle back on the app.
        tab.opener = null;
        tab.location.href = link;
        revokeWhenWindowCloses(tab, link, 2000, this.zone);
    }

    private show(): void {
        this.shown = true;
        this.cdr.markForCheck();
    }

    private end(): void {
        clearTimeout(this.showTimer);
        this.opening = null;
        this.shown = false;
        this.cdr.markForCheck();
    }
}
