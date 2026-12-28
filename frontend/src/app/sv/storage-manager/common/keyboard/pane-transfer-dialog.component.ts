import { Component, computed, linkedSignal, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { ClipboardPasteExecutorService } from '../../file-actions/clipboard/clipboard-paste-executor.service';
import { PaneTransferService } from './pane-transfer.service';

@Component({
    selector: 'app-pane-transfer-dialog',
    templateUrl: './pane-transfer-dialog.component.html',
    styleUrls: ['./pane-transfer-dialog.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class PaneTransferDialogComponent implements OnDestroy {

    readonly chosen = linkedSignal(() => this.transfers.request()?.preselected ?? null);

    readonly verb = computed(() => this.transfers.request()?.action === 'move' ? 'Move' : 'Copy');

    readonly title = computed(() => {
        const request = this.transfers.request();
        if (!request) { return ''; }
        const what = request.items.length === 1 ? request.items[0].name : `${request.items.length} items`;
        return `${this.verb()} ${what}`;
    });

    private readonly choice = computed(() =>
        this.transfers.request()?.choices.find(c => c.paneId === this.chosen()));

    readonly canConfirm = computed(() => !!this.choice() && !this.choice().refusal);

    constructor(readonly transfers: PaneTransferService, private executor: ClipboardPasteExecutorService) {}

    ngOnDestroy(): void {
        this.close();
    }

    close(): void {
        this.transfers.close();
    }

    confirm(event?: Event): void {
        event?.preventDefault();
        if (!this.canConfirm()) {
            return;
        }
        const request = this.transfers.request();
        const choice = this.choice();
        void this.executor.transfer(
            { storageDescriptor: request.source, items: request.items, action: request.action },
            { storageDescriptor: choice.destination.storageDescriptor, prefix: choice.destination.prefix });
        this.close();
    }
}
