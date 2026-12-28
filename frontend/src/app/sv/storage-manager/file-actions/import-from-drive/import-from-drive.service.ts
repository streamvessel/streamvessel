import { Injectable } from '@angular/core';
import { catchError, firstValueFrom, of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { DriveAuthService } from '../../connectors/drive/drive-auth.service';
import { GrantCancelled } from '../../connectors/drive/drive-destination';
import { DriveFile, isGoogleAppsFile } from '../../connectors/drive/drive-file';
import { FileCopyMoveService } from '../file-copy-move/file-copy-move.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { getFileExtension } from '../../common/key-path';

/** Never stored: ConnectorRegistry dispatches on `connector` alone, so a scope is all a
 *  transfer needs. */
const DRIVE_SOURCE: ConnectionScope = {
    connectionId: 'drive:import', connector: 'drive', rootId: 'drive',
};

function itemFor(file: DriveFile): ExplorerItem {
    // Drive permits '/' in a name and S3 reads it as a path separator.
    const name = file.name.replace(/\//g, '_').trim() || file.id;
    return {
        id: file.id,
        parentId: DRIVE_SOURCE.rootId,
        name,
        displayPath: name,
        isFolder: false,
        extension: getFileExtension(name),
        size: file.size,
    };
}

function skipNote(refused: number, unavailable: number): string {
    const parts = [
        refused ? `${refused} Google Doc${refused > 1 ? 's' : ''} skipped `
            + '(download from Drive first)' : '',
        unavailable ? `${unavailable} unavailable` : '',
    ].filter(Boolean);
    return parts.length ? ` — ${parts.join(', ')}` : '';
}

@Injectable()
export class ImportFromDriveService {

    private running = false;

    constructor(private driveAuth: DriveAuthService,
                private copyMove: FileCopyMoveService,
                private storage: ConnectorRegistry,
                private messages: AppMessagesService) {
    }

    async import(scope: ConnectionScope, folderId: string): Promise<void> {
        // Two clicks would open two consent windows and run two imports.
        if (this.running) {
            return;
        }
        this.running = true;
        try {
            await this.pickAndImport(scope, folderId);
        } finally {
            this.running = false;
        }
    }

    private async pickAndImport(scope: ConnectionScope, folderId: string): Promise<void> {
        // Started before the first await so it still runs inside the click: Chrome grants
        // an optional permission only from within the gesture that asked.
        const granting = this.driveAuth.requestDriveAccess();
        if (!await granting) {
            this.messages.showWarn('Stream Vessel needs permission to reach Google Drive.');
            return;
        }
        let described: (DriveFile | null)[];
        try {
            const ids = await firstValueFrom(this.driveAuth.pickFiles());
            described = await Promise.all(ids.map(id => this.describe(id)));
        } catch (error) {
            if (!(error instanceof GrantCancelled)) {
                this.messages.showError(error, 'Could not reach Google Drive');
            }
            return;
        }
        const found = described.filter((file): file is DriveFile => !!file);
        const unavailable = described.length - found.length;
        const importable = found.filter(file => !isGoogleAppsFile(file));
        const refused = found.length - importable.length;
        if (!importable.length) {
            this.messages.showWarn('To import a Google Doc or Sheet, download it from Drive '
                + 'first: open it, then File → Download → Word (.docx) or Excel (.xlsx). '
                + "Google's own formats can't be copied directly.");
            return;
        }
        this.messages.showInfo(
            `Importing ${importable.length} from Google Drive${skipNote(refused, unavailable)}`);
        await this.transfer(scope, folderId, importable);
    }

    private async transfer(scope: ConnectionScope, folderId: string,
                           files: DriveFile[]): Promise<void> {
        const batchId = crypto.randomUUID();
        await this.copyMove.copyMoveChecked(files.map(file => ({
            sourceStorageDescriptor: DRIVE_SOURCE,
            destinationStorageDescriptor: scope,
            copyMoveItemsHandle: { action: 'copy', sourceItem: itemFor(file) },
            destinationPrefix: folderId,
            batchId,
        })));
        // The relay uploads through the destination connector, which caches one S3 client
        // per batch and frees it only on release, once every file above has gone through.
        this.storage.for(scope).releaseBatch(batchId);
    }

    /** Null when Drive says the file is gone or not ours, so the rest of the pick runs. */
    private describe(id: string): Promise<DriveFile | null> {
        return firstValueFrom(this.driveAuth.describeFile(id).pipe(
            catchError((error: HttpErrorResponse) => error.status === 404 || error.status === 403
                ? of(null)
                : throwError(() => error))));
    }
}
