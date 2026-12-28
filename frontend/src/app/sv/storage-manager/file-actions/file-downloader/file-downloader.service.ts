import { Injectable, NgZone } from '@angular/core';
import { FileDownloadEvent } from "./file-downloader.component";
import { catchError, map } from "rxjs/operators";
import { EMPTY, MonoTypeOperatorFunction, Observable, Subject, defer, finalize, from, ignoreElements, mergeMap, of, switchMap, tap } from "rxjs";
import { ConnectorRegistry } from "../../connectors/connector-registry.service";
import { AnalyticsService } from '../../../../service/analytics.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { outsideZone } from '../../../../utils/zone';
import { DefaultApp } from '../../../../service/runtime/default-app';
import { DownloadsFolder } from '../../../../service/runtime/downloads-folder';
import { chromeExtension, desktopApp } from '../../../../service/target';
import { readDownloadHead } from '../../common/read-head';
import { wholeFileLink } from '../../common/whole-file-link';
import { revokeIfObjectUrl } from '../../common/object-url';
import { localName } from './local-name';
import { answersAsDownload } from './answers-as-download';
import { SaveFilePicker, discardEmpty } from './save-file-picker';
import { writeStream } from './write-stream';
import { LargeFilePrompt } from './large-file-prompt.component';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { ConnectionScope, onAccount, storageRef } from '../../common/connection-scope';

/** A save that finishes sooner says so once, not "Saving…" and "Saved" together. */
const NOTICE_DELAY_MS = 1000;

/** Past this, reading a file whole before saving it is slow, unseen and may run out of memory. */
export const LARGE_READ_BYTES = 500_000_000;

interface PresignedDownload {
    downloadFileName: string;
    downloadUrl: string;
}

@Injectable()
export class FileDownloaderService {

    // Long-lived: an error reaching this Subject unsubscribes it for the session,
    // so every request catches its own inside the mergeMap.
    private readonly downloadRequests$ = new Subject<FileDownloadEvent>();

    constructor(
        private storage: ConnectorRegistry,
        private analyticsService: AnalyticsService,
        private appMessagesService: AppMessagesService,
        private types: ConnectionTypeResolver,
        private zone: NgZone,
        private deletions: FolderDeletions,
        private downloadsFolder: DownloadsFolder,
        private savePicker: SaveFilePicker,
        private largeFile: LargeFilePrompt,
        private defaultApp: DefaultApp,
    ) {
    }

    // Arrow, not a method: catchError calls the selector unbound.
    private reportAndSkip = (err: unknown): Observable<never> => {
        this.appMessagesService.showError(err, 'Download failed');
        return EMPTY;
    };

    download(event: FileDownloadEvent): void {
        this.downloadRequests$.next(event);
    }

    downloads(): Observable<PresignedDownload> {
        // mergeMap, not switchMap: a selection asks for several at once, and switching
        // cancelled every one but the last.
        return this.downloadRequests$.pipe(mergeMap(event =>
            this.guarded(event, () => {
                if (desktopApp()) {
                    return this.saveToDownloads(event);
                }
                return this.types.typeOf(event.storageDescriptor.connectionId).pipe(
                    switchMap(type => type === ConnectionTypeEnum.local ? this.deviceLink(event) : this.presignedLink(event)),
                    tap(() => this.analyticsService.trackFileDownload(event.storageDescriptor.connector)),
                    map(downloadUrl => ({ downloadFileName: event.name, downloadUrl })));
            }),
        ));
    }

    /** Whether `saveAs` can serve this place: in the extension, a connection this device holds,
     *  whose bytes the page may read. Brave has no save dialog. */
    savesAs(scope: ConnectionScope): boolean {
        return chromeExtension() && this.savePicker.available && !onAccount(scope);
    }

    /** Streams the file into one the user picks. Call it from the click: the dialog needs its gesture. */
    saveAs(event: FileDownloadEvent): void {
        this.guarded(event, () => from(this.savePicker.pick(localName(event.name))).pipe(
            switchMap(file => file ? this.streamInto(file, event) : EMPTY)),
        ).subscribe();
    }

    /** Whether `openWithDefaultApp` works in this build. */
    get opensWithDefaultApp(): boolean { return this.defaultApp.available; }

    /**
     * Opens a copy with the system's own program for its type, and completes once it was asked.
     * `name` is one `defaultAppName` gave. A file with a link is copied by the main process, any
     * other is read here first; `onProgress` hears either, outside the zone. Unsubscribing cancels.
     */
    openWithDefaultApp({ storageDescriptor: scope, key, name }: FileDownloadEvent,
                       onProgress?: (bytes: number) => void): Observable<never> {
        const connector = this.storage.for(scope);
        return defer(() => connector.streamingUrl?.(scope, key) ?? of(undefined)).pipe(
            switchMap(link => link ? of(link) : readDownloadHead(connector, scope, key, Infinity, this.zone, onProgress)),
            switchMap(source => this.defaultApp.open(source, localName(name), onProgress)),
            tap(() => this.appMessagesService.showInfo(`Opened a copy of ${name}. Changes to it are not saved to your storage.`)),
            ignoreElements(),
            catchError(err => {
                this.appMessagesService.showError(err, `Could not open ${name}`);
                return EMPTY;
            }));
    }

    /** `start`, unless a running delete holds the file; its failure is reported, never thrown. */
    private guarded<T>(event: FileDownloadEvent, start: () => Observable<T>): Observable<T> {
        // defer: a synchronous throw here must land in catchError, not on the Subject.
        return defer(() => {
            const refusal = this.deletions.refusalFor(storageRef(event.storageDescriptor), [event.key]);
            if (refusal) {
                this.appMessagesService.showInfo(refusal);
                return EMPTY;
            }
            return start();
        }).pipe(catchError(this.reportAndSkip));
    }

    /**
     * A connection this device holds: the browser downloads the file from the storage by itself,
     * like any other. Where there is no link (WebDAV, inside an archive), or the storage does not
     * answer it as a download, the page reads the file the way it reads everything else, and the
     * browser saves that, showing nothing until it is read. A large one is offered Save as… first.
     */
    private deviceLink(event: FileDownloadEvent): Observable<string> {
        const { storageDescriptor: scope, key } = event;
        const connector = this.storage.for(scope);
        return defer(() => connector.saveUrl?.(scope, key) ?? of(undefined)).pipe(
            switchMap(async link => link && await answersAsDownload(link) ? link : undefined),
            switchMap(link => link ? of(link) : this.readUnlessSavedAs(event)),
            outsideZone(this.zone),
        );
    }

    private readUnlessSavedAs(event: FileDownloadEvent): Observable<string> {
        const read = this.readWhole(event).pipe(this.noticeIfSlow(`Downloading ${event.name}…`));
        if (!(event.size > LARGE_READ_BYTES) || !this.savesAs(event.storageDescriptor)) {
            return read;
        }
        return defer(() => this.zone.run(() => this.largeFile.ask(event.name, event.size))).pipe(
            switchMap(answer => {
                // The answer is a click of its own, so the save dialog has the gesture it needs.
                if (answer === 'saveAs') { this.zone.run(() => this.saveAs(event)); }
                return answer === 'download' ? read : EMPTY;
            }));
    }

    /** Into an object URL, which the component releases. Not `mediaUrl`, the viewers' read: GitHub
     *  refuses it for release assets, artifacts and LFS files. */
    private readWhole({ storageDescriptor, key }: FileDownloadEvent): Observable<string> {
        return defer(() => this.storage.for(storageDescriptor).downloadStream(storageDescriptor, key)).pipe(
            switchMap(stream => new Response(stream).blob()),
            map(blob => URL.createObjectURL(blob)));
    }

    private presignedLink({ storageDescriptor, key }: FileDownloadEvent): Observable<string> {
        return defer(() => this.storage.for(storageDescriptor).mediaUrl(storageDescriptor, key)).pipe(
            map(({ presignedLink }) => presignedLink as string));
    }

    private streamInto(file: FileSystemFileHandle, event: FileDownloadEvent): Observable<never> {
        return defer(() => this.storage.for(event.storageDescriptor).downloadStream(event.storageDescriptor, event.key)).pipe(
            switchMap(stream => writeStream(async () => file, stream)),
            catchError(async error => {
                await discardEmpty(file);
                throw error;
            }),
            // The bytes are pumped chunk by chunk, and Zone.js would answer every chunk with a
            // change detection pass. The outcome comes back in, so the toast is drawn.
            outsideZone(this.zone),
            // No browser shows this download, so the app says it is running and when it is done.
            this.noticeIfSlow(`Saving ${file.name}…`),
            tap(() => {
                this.analyticsService.trackFileDownload(event.storageDescriptor.connector);
                this.appMessagesService.showSuccess(`Saved ${file.name}`);
            }),
            ignoreElements(),
        );
    }

    /** Says `message` once the source has run for a while. It enters the zone itself, or a source
     *  subscribed outside would leave the toast undrawn. */
    private noticeIfSlow<T>(message: string): MonoTypeOperatorFunction<T> {
        return source => defer(() => {
            const notice = setTimeout(() => this.zone.run(() => this.appMessagesService.showInfo(message)), NOTICE_DELAY_MS);
            return source.pipe(finalize(() => clearTimeout(notice)));
        });
    }

    /**
     * Into the user's Downloads folder, by the same link a selection of several takes
     * (`wholeFileLink`), which the desktop app's main process streams to disk. Emits
     * nothing: the file is on disk when it completes.
     */
    private saveToDownloads(event: FileDownloadEvent): Observable<never> {
        return wholeFileLink(this.storage.for(event.storageDescriptor), event.storageDescriptor, event.key).pipe(
            switchMap(link => defer(() => this.downloadsFolder.save(link, localName(event.name))).pipe(
                finalize(() => revokeIfObjectUrl(link)))),
            tap(() => {
                this.analyticsService.trackFileDownload(event.storageDescriptor.connector);
                // No browser shows this download, so the app says where it went.
                this.appMessagesService.showSuccess(`Saved ${event.name} to Downloads`);
            }),
            ignoreElements(),
        );
    }
}
