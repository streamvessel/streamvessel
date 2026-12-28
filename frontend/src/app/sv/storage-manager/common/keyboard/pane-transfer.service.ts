import { Injectable, signal } from '@angular/core';
import { ConnectionScope } from '../connection-scope';
import { ExplorerItem } from '../explorer-item';
import { PaneDestination } from './action-target';

export interface PaneChoice {
    paneId: string;
    destination: PaneDestination;
    /** Why this pane cannot take the items; null when it can. */
    refusal: string | null;
}

export interface PaneTransferRequest {
    action: 'copy' | 'move';
    source: ConnectionScope;
    items: ExplorerItem[];
    /** Other panes' destinations, in pane order, and which one to preselect. */
    choices: PaneChoice[];
    preselected: string;
}

@Injectable({ providedIn: 'root' })
export class PaneTransferService {
    readonly request = signal<PaneTransferRequest | null>(null);

    open(request: PaneTransferRequest): void {
        this.request.set(request);
    }

    close(): void {
        this.request.set(null);
    }
}
