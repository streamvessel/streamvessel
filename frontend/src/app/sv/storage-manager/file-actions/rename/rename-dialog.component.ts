import { AfterViewInit, Component, ElementRef, HostListener, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { RenameRequest, RenameService } from './rename.service';
import { checkNewName, limitsKeyBytes, NameCheck, selectionEnd } from './rename-name';

@Component({
    selector: 'app-rename-dialog',
    templateUrl: './rename-dialog.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class RenameDialogComponent implements AfterViewInit {

    @ViewChild('nameInput') private nameInput?: ElementRef<HTMLInputElement>;

    readonly scope: ConnectionScope;
    readonly item: ExplorerItem;
    /** S3 has no rename: a folder is copied object by object, and the user should know. */
    readonly copiesToRename: boolean;
    name: string;
    busy = false;
    serverError = '';

    constructor(private config: DynamicDialogConfig<RenameRequest>,
                private ref: DynamicDialogRef,
                private renames: RenameService) {
        this.scope = this.config.data.storageDescriptor;
        this.item = this.config.data.item;
        this.name = this.item.name;
        this.copiesToRename = this.item.isFolder && !this.renames.renamesInPlace(this.scope);
    }

    get check(): NameCheck {
        return checkNewName(this.name, this.item, limitsKeyBytes(this.scope));
    }

    get message(): string {
        return this.serverError || this.check.message;
    }

    ngAfterViewInit(): void {
        const input = this.nameInput?.nativeElement;
        if (!input) {
            return;
        }
        input.focus();
        input.setSelectionRange(0, selectionEnd(this.item.name, this.item.isFolder));
    }

    @HostListener('document:keydown.escape')
    onEscape(): void {
        if (!this.busy) {
            this.ref.close();
        }
    }

    cancel(): void {
        if (!this.busy) {
            this.ref.close();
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

    async submit(): Promise<void> {
        if (this.busy || !this.check.ok) {
            return;
        }
        this.setBusy(true);
        try {
            await this.renames.rename(this.scope, this.item, this.name);
            this.ref.close();
        } catch (error) {
            this.serverError = refusalMessage(error);
        } finally {
            this.setBusy(false);
        }
    }

    private setBusy(busy: boolean): void {
        this.busy = busy;
        this.config.closable = !busy;
    }
}

function refusalMessage(error: unknown): string {
    if (typeof error === 'string' && error) {
        return error;
    }
    const err = error as { error?: { message?: unknown }; message?: unknown } | null;
    const message = err?.error?.message || err?.message;
    return typeof message === 'string' ? message : 'The rename failed.';
}
