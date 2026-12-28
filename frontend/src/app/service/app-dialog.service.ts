import { ApplicationRef, DestroyRef, Injectable, Injector, Provider, Type, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { NavigationStart, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs';
import { DialogService, DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';

const SIGN_IN_PAGE = /^\/login(?:[/?#]|$)/;

/**
 * A dialog lives on the page body, not in the screen that opened it, so it would outlast that screen.
 * Non-modal panels (upload and copy progress) are left alone: closing one skips its own stop path.
 *
 * A dialog is closable, with its X and Esc, unless its config says `closable: false`. PrimeNG 17
 * read it that way; 21 passes the option through as it is, so an unset one hid the X and made Esc
 * do nothing in every dialog that did not ask for them.
 */
@Injectable()
export class AppDialogService extends DialogService {

    constructor() {
        super(inject(ApplicationRef), inject(Injector), inject(DOCUMENT));
        inject(DestroyRef).onDestroy(() => this.closeModal());
        inject(Router).events.pipe(
            filter((e): e is NavigationStart => e instanceof NavigationStart && SIGN_IN_PAGE.test(e.url)),
            takeUntilDestroyed(),
        ).subscribe(() => this.closeModal());
    }

    override open<T, DataType = any, InputValuesType extends Record<string, any> = {}>(
        componentType: Type<T>, config: DynamicDialogConfig<DataType, InputValuesType>): DynamicDialogRef<T> | null {
        return super.open(componentType, { ...config, closable: config?.closable !== false });
    }

    private closeModal(): void {
        [...this.dialogComponentRefMap]
            .filter(([, dialog]) => dialog.instance.ddconfig?.modal !== false)
            .forEach(([ref]) => ref.close());
    }
}

export function provideDialogService(): Provider {
    return { provide: DialogService, useClass: AppDialogService };
}
