import { Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, map } from 'rxjs';
import { parseBucketPath } from '@stream-vessel/s3-endpoint-kit';
import { S3BackendConnectionService } from '../connectors/s3/backend/s3-backend-connection.service';
import { ExplorerPanesService } from './explorer-panes.service';
import { S3StateService } from './s3-state.service';
import { ConnectionScope } from '../common/connection-scope';
import { pathOf } from '../../../service/stale-toasts';

export type OpenFolderResult = 'opened' | 'connectionGone';

export interface OpenFolderOptions {
    /** Look the connection up among those shared with the user as well as their own. */
    includeShared?: boolean;
    /** Put the explorer in place of the page that asked, for a link Back must not reach again (`/open`). */
    replaceUrl?: boolean;
    /**
     * Where the folder opens: by default it replaces the workspace; `focused` shows it in the
     * focused pane and `new` in a pane of its own, keeping the others (`ExplorerPanesService.showAt`).
     */
    pane?: 'focused' | 'new';
    /**
     * With `pane`: the item the pane then shows, absolute, as a link names it (a file, or a folder
     * with or without its slash), and whether a file opens in the viewer as well. The pane finds out
     * which it is (`FileExplorerComponent`'s reveal); `folder` is where it starts looking.
     */
    reveal?: { id: string; view?: boolean };
}

/**
 * Opens a folder of an account connection in the explorer through the workspace, never the URL:
 * the URL is read only for `?open=` and `?path=` (`docs/design-notes/explorer.md`), and a folder
 * that lived there would be one more thing a reload re-applies over what the user did since.
 *
 * Provided by the component that uses it: ExplorerPanesService belongs to SvModule's injector.
 */
@Injectable()
export class FolderOpener {

    constructor(private connections: S3BackendConnectionService,
                private panes: ExplorerPanesService,
                private state: S3StateService,
                private router: Router) {
    }

    /**
     * `folder` is absolute and slash-terminated, or empty for the bucket's root.
     */
    open(connectionId: string, bucket: string, folder: string,
         { includeShared = false, replaceUrl = false, pane, reveal }: OpenFolderOptions = {}): Observable<OpenFolderResult> {
        return this.connections.getConnections(includeShared).pipe(map(connections => {
            const connection = connections.find(c => c.connectionId === connectionId);
            if (!connection) return 'connectionGone';
            // The scope the bucket selector will emit for this connection. A scoped one emits its
            // own root, and a pane that names another is a different storage to it.
            const scoped = parseBucketPath(connection.bucketPath);
            const scope: ConnectionScope = {
                connectionId,
                rootId: scoped.bucket || bucket,
                accountConnection: true,
                ...(scoped.bucket && scoped.prefix ? { rootPrefix: scoped.prefix } : {}),
            };
            // `showAt` keeps the panes it is given, so it waits for them to be read back.
            const ready = pane ? this.panes.whenHydrated : this.state.whenReady();
            void ready.then(() => {
                // A folder is a place the Explorer view opens; the tree-table has no current folder,
                // and nothing there takes a reveal.
                this.state.saveActiveView('explorer');
                if (pane) {
                    this.panes.showAt(scope, folder || undefined, pane === 'new',
                        { id: reveal?.id ?? folder, view: !!reveal?.view });
                } else {
                    this.panes.openAt(scope, folder || undefined);
                }
                // Already in the explorer, the pane moves itself and writes its own ?path=. A
                // navigation here would drop that ?path=, which a lone pane follows back to the root.
                if (!pane || !this.onExplorer()) {
                    void this.router.navigate(['s3-explorer'], { replaceUrl });
                }
            });
            return 'opened';
        }));
    }

    private onExplorer(): boolean {
        return pathOf(this.router.url) === '/s3-explorer';
    }
}
