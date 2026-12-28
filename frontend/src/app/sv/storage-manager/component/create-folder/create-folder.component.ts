import { AfterViewInit, Component, DestroyRef, ElementRef, HostListener, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DynamicDialogConfig, DynamicDialogRef } from "primeng/dynamicdialog";
import { lastValueFrom } from 'rxjs';
import { ConnectionScope } from "../../common/connection-scope";
import { ExplorerItem } from '../../common/explorer-item';
import { summarizeError } from '../../../../service/app-messages.service';
import { CreateFolderActionExecutorService } from "./create-folder-action-executor.service";
import { CreateFolderEvent } from "./CreateFolderEvent";
import { checkFolderName, FolderNameCheck } from './folder-name';
import { limitsKeyBytes } from '../../file-actions/rename/rename-name';
import { ActionsService } from '../../file-actions/actions.service';

@Component({
    selector: 'app-create-folder',
    templateUrl: './create-folder.component.html',
    styleUrls: ['./create-folder.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class CreateFolderComponent implements OnInit, AfterViewInit {

    @ViewChild('nameInput') private nameInput?: ElementRef<HTMLInputElement>;

    readonly scope: ConnectionScope;
    /** The folder the new one goes in. The field holds the new folder's own name only. */
    readonly parentId: string;
    location = '';
    name = '';
    busy = false;
    serverError = '';
    private siblings: ExplorerItem[] = [];
    /** Settles once the clash check has its listing, so an early Enter cannot skip it. */
    private listed: Promise<unknown> = Promise.resolve();

    constructor(private config: DynamicDialogConfig<CreateFolderEvent>,
                private ref: DynamicDialogRef,
                private folders: CreateFolderActionExecutorService,
                private actions: ActionsService,
                private destroyRef: DestroyRef) {
        this.scope = config.data.storageDescriptor;
        this.parentId = config.data.key;
    }

    get check(): FolderNameCheck {
        return checkFolderName(this.name, this.parentId, this.siblings, limitsKeyBytes(this.scope));
    }

    /** Empty and untouched says nothing: the disabled Create says it already. */
    get message(): string {
        return this.serverError || (this.name === '' ? '' : this.check.message);
    }

    ngOnInit(): void {
        this.folders.location(this.scope, this.parentId)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(location => this.location = location);
        this.listed = new Promise<void>(settle => this.folders.siblings(this.scope, this.parentId)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: rows => { this.siblings = rows; settle(); },
                error: () => settle(),
                complete: () => settle(),
            }));
    }

    ngAfterViewInit(): void {
        this.nameInput?.nativeElement.focus();
    }

    @HostListener('document:keydown.escape', ['$event'])
    onEscape(event?: Event): void {
        if (!this.busy && !(event as KeyboardEvent | undefined)?.isComposing) {
            this.cancel();
        }
    }

    onEnter(event: Event): void {
        if (!(event as KeyboardEvent).isComposing) {
            void this.submit();
        }
    }

    onInput(value: string): void {
        this.name = value;
        this.serverError = '';
    }

    cancel(): void {
        this.ref.close();
    }

    openExisting(): void {
        const existing = this.check.existing;
        if (existing) {
            this.ref.close();
            this.actions.openFolder({ storageDescriptor: this.scope, folderId: existing.id });
        }
    }

    async submit(): Promise<void> {
        if (this.busy || !this.check.ok) {
            return;
        }
        this.setBusy(true);
        try {
            await this.listed;
            if (!this.check.ok) {
                return;
            }
            await lastValueFrom(this.folders.createFolder(this.scope, this.parentId, this.name));
            this.ref.close();
        } catch (error) {
            this.serverError = summarizeError(error, 'The folder could not be created');
        } finally {
            this.setBusy(false);
        }
    }

    private setBusy(busy: boolean): void {
        this.busy = busy;
        this.config.closable = !busy;
    }
}
