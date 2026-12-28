import { Component, ChangeDetectionStrategy } from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Observable } from 'rxjs';
import { DeletionProgress } from '../file-copy-move/transfer-progress/TransferProgressData';

export interface FolderDeleteState {
    title: string;
    rows: readonly DeletionProgress[];
    stoppable: boolean;
    stopping: boolean;
    outcome?: { ok: boolean; title: string; detail: string };
}

export interface FolderDeleteFollow {
    state$: Observable<FolderDeleteState>;
    stop: () => void;
}

/** Closes with true when sent to the background, and with nothing once the delete has ended. */
@Component({
    selector: 'app-folder-delete-dialog',
    template: `
        <div *ngIf="state$ | async as state" class="folder-delete" data-testid="folder-delete-dialog">
            <h2 class="folder-delete-title" data-testid="folder-delete-title">{{ state.outcome?.title ?? state.title }}</h2>
            <app-deletion-rows class="folder-delete-rows" [rows]="state.rows" [showErrors]="false"></app-deletion-rows>
            <ng-container *ngIf="!state.outcome; else ended">
                <p-progressBar mode="indeterminate" [style]="{ height: '6px' }"></p-progressBar>
                <p class="m-0 text-sm text-color-secondary">Keep this tab open until it finishes.</p>
                <div class="folder-delete-actions">
                    <p-button *ngIf="state.stoppable" styleClass="p-button-text p-button-danger" data-testid="folder-delete-stop"
                              [label]="state.stopping ? 'Stopping…' : 'Stop'" [disabled]="state.stopping"
                              (onClick)="stop()"></p-button>
                    <p-button label="Run in background" styleClass="p-button-outlined" data-testid="folder-delete-background"
                              (onClick)="ref.close(true)"></p-button>
                </div>
            </ng-container>
            <ng-template #ended>
                <p class="m-0" [class.text-red-600]="!state.outcome!.ok" data-testid="folder-delete-outcome">{{ state.outcome!.detail }}</p>
                <div class="folder-delete-actions">
                    <p-button label="Close" data-testid="folder-delete-close" (onClick)="ref.close()"></p-button>
                </div>
            </ng-template>
        </div>
    `,
    styles: [`
        .folder-delete { display: flex; flex-direction: column; gap: .75rem; padding-top: 1rem; }
        .folder-delete-title { margin: 0; font-size: 1.15rem; overflow-wrap: anywhere; }
        .folder-delete-rows { margin: 0 -1.25rem; max-height: 40vh; overflow-y: auto; }
        .folder-delete-actions { display: flex; justify-content: flex-end; gap: .5rem; }
    `],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class FolderDeleteDialogComponent {

    readonly state$: Observable<FolderDeleteState>;
    readonly stop: () => void;

    constructor(config: DynamicDialogConfig<FolderDeleteFollow>, readonly ref: DynamicDialogRef) {
        this.state$ = config.data!.state$;
        this.stop = config.data!.stop;
    }
}
