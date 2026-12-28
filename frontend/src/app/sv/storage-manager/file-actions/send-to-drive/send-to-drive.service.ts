import { Injectable } from '@angular/core';
import { catchError, firstValueFrom, of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { DriveAuthService } from '../../connectors/drive/drive-auth.service';
import { DriveDestination, GrantCancelled } from '../../connectors/drive/drive-destination';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FileCopyMoveService } from '../file-copy-move/file-copy-move.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';

/** Its own prefix: S3C_ belongs to CredentialsStorageService. */
const REMEMBERED_KEY = 'DRIVE_DEST_folders';

@Injectable()
export class SendToDriveService {

    /** A synchronous snapshot: the menu is built during a click and cannot await. */
    destinations: DriveDestination[] = [];

    constructor(private driveAuth: DriveAuthService,
                private storage: KeyValueStorage,
                private copyMove: FileCopyMoveService,
                private messages: AppMessagesService) {
        void this.refresh();
    }

    async refresh(): Promise<void> {
        this.destinations = await this.remembered();
    }

    /** Folders already granted, most recently used first. */
    async remembered(): Promise<DriveDestination[]> {
        return await this.storage.get<DriveDestination[]>(REMEMBERED_KEY) ?? [];
    }

    /**
     * `destination` absent means "ask Google". The host permission is requested first
     * and synchronously, because Chrome only grants it inside the user gesture that
     * reaches here.
     */
    async send(scope: ConnectionScope, items: ExplorerItem[],
               destination?: DriveDestination): Promise<void> {
        const files = items.filter(item => !item.isFolder);
        const skipped = items.length - files.length;
        if (!files.length) {
            this.messages.showWarn('Google Drive can only receive files here — select some.');
            return;
        }
        // Started before the first await so it still runs inside the click: Chrome grants
        // an optional permission only from within the gesture that asked.
        const granting = this.driveAuth.requestDriveAccess();
        if (!await granting) {
            this.messages.showWarn('Stream Vessel needs permission to reach Google Drive.');
            return;
        }
        const target = await this.resolve(destination);
        if (!target) {
            return;
        }
        files.forEach(item => void this.copyMove.copyMove({
            sourceStorageDescriptor: scope,
            destinationStorageDescriptor: {
                // Never stored: ConnectorRegistry dispatches on `connector` alone, so a
                // scope is all a transfer needs.
                connectionId: `drive:${target.id}`,
                connector: 'drive',
                rootId: target.id,
                rootName: target.name,
            },
            copyMoveItemsHandle: { action: 'copy', sourceItem: item },
            destinationPrefix: '',
            batchId: crypto.randomUUID(),
        }));
        this.messages.showInfo(skipped
            ? `Sending ${files.length} to ${target.name} — ${skipped} folder${skipped > 1 ? 's' : ''} skipped, Drive can only receive files here`
            : `Sending ${files.length} to ${target.name}`);
    }

    /** A remembered folder can be revoked in Drive at any time; then we ask again. */
    private async resolve(destination?: DriveDestination): Promise<DriveDestination | null> {
        try {
            if (destination) {
                // Re-read rather than trust the stored copy: a folder renamed in Drive
                // would otherwise keep its old name in the menu and in every toast.
                const fresh = await this.stillGranted(destination);
                if (fresh) {
                    await this.remember(fresh);
                    return fresh;
                }
            }
            const picked = await firstValueFrom(this.driveAuth.pickDestinations());
            if (!picked.length) {
                return null;
            }
            // Google granted every folder in the pick. Keeping only the first would make
            // the user consent again for access they already gave.
            for (const folder of [...picked].reverse()) {
                await this.remember(folder);
            }
            return picked[0];
        } catch (error) {
            if (!(error instanceof GrantCancelled)) {
                this.messages.showError(error, 'Could not reach Google Drive');
            }
            return null;
        }
    }

    /** Null when Drive says it is gone. Any other failure propagates: treating a 5xx or
     *  an offline browser as "revoked" would reopen the consent screen for nothing. */
    private async stillGranted(destination: DriveDestination): Promise<DriveDestination | null> {
        return firstValueFrom(this.driveAuth.describeDestination(destination.id).pipe(
            catchError((error: HttpErrorResponse) => error.status === 404 || error.status === 403
                ? of(null)
                : throwError(() => error))));
    }

    private async remember(destination: DriveDestination): Promise<void> {
        const kept = (await this.remembered()).filter(d => d.id !== destination.id);
        await this.storage.set(REMEMBERED_KEY, [destination, ...kept]);
        await this.refresh();
    }
}
