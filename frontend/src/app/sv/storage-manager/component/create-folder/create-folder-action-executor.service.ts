import { Inject, Injectable, Type } from '@angular/core';
import { CreateFolderEvent } from "./CreateFolderEvent";
import { DialogService } from "primeng/dynamicdialog";
import { CREATE_FOLDER_DIALOG } from '../../file-actions/dialog-components';
import { ConnectionScope, storageRef, WithStorage } from "../../common/connection-scope";
import { catchError, map, Observable, of, Subject, take, tap, throwError } from "rxjs";
import { S3Object } from "../../service/dto/s3-object";
import { ConnectorRegistry } from "../../connectors/connector-registry.service";
import { AnalyticsService } from '../../../../service/analytics.service';
import { BucketSearchService } from "../../search/bucket-search.service";
import { ExplorerChange } from "../../common/explorer-change";
import { folderEntry } from '../../common/explorer-entry';
import { ExplorerItem } from '../../common/explorer-item';
import { ActionOverlayService } from '../../file-actions/action-overlay.service';
import { FolderDeletions } from '../../file-actions/delete-object/folder-deletions.service';

@Injectable()
export class CreateFolderActionExecutorService {

    private readonly resultSubject = new Subject<WithStorage<S3Object>>();
    readonly result$: Observable<WithStorage<S3Object>> = this.resultSubject.asObservable();

    private readonly changesSubject = new Subject<ExplorerChange>();
    readonly changes$: Observable<ExplorerChange> = this.changesSubject.asObservable();

    constructor(private dialogService: DialogService,
                private storage: ConnectorRegistry,
                private analyticsService: AnalyticsService,
                private bucketSearch: BucketSearchService,
                private overlay: ActionOverlayService,
                private deletions: FolderDeletions,
                @Inject(CREATE_FOLDER_DIALOG) private dialog: Type<unknown>) {
    }

    openCreateFolderDialog(event: CreateFolderEvent) {
        const ref = this.dialogService.open(this.dialog, {
            header: "Create folder",
            modal: true,
            closable: true,
            // The dialog handles Escape itself, so it can refuse while a create is in flight.
            closeOnEscape: false,
            // The dialog focuses its own field once it has rendered.
            focusOnShow: false,
            width: '28rem',
            breakpoints: { '640px': '90vw' },
            data: event,
        });
        // PrimeNG returns null instead of a second dialog of the same component.
        if (!ref) {
            return;
        }
        this.overlay.markOpen();
        ref.onClose.pipe(take(1)).subscribe(() => this.overlay.markClosed());
    }

    /** What the folder holds now, for the dialog's clash check. Empty when it cannot be listed:
     *  the create itself is then the check. */
    siblings(scope: ConnectionScope, parentId: string): Observable<ExplorerItem[]> {
        return this.storage.for(scope).listItems(scope, parentId).pipe(
            map(listing => listing.rows),
            catchError(() => of([])),
        );
    }

    /** The parent as a path from the scope root ("bucket/reports/2026/"), or '' when unknown. */
    location(scope: ConnectionScope, parentId: string): Observable<string> {
        return this.storage.for(scope).ancestors(scope, parentId).pipe(
            map(chain => chain.map(folder => `${folder.name}/`).join('')),
            catchError(() => of('')),
        );
    }

    createFolder(scope: ConnectionScope, parentId: string, name: string): Observable<S3Object> {
        const refusal = this.deletions.refusalInto(storageRef(scope), `${parentId}${name}/`);
        if (refusal) {
            return throwError(() => new Error(refusal));
        }
        return this.storage.for(scope)
            .createFolder(scope, parentId, name)
            .pipe(
                tap((s3Object: S3Object) => {
                    this.analyticsService.trackCreateFolder(scope.connector);
                    this.bucketSearch.invalidate(scope.connectionId, scope.rootId);
                    const ref = storageRef(scope);
                    this.resultSubject.next({ ...s3Object, storage: ref });
                    this.changesSubject.next({
                        storage: ref, parentId, entryIsFolder: true,
                        entry: { row: folderEntry(scope, parentId, name, s3Object.permission) },
                    });
                }),
            );
    }
}
