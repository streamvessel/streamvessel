import { ChangeDetectionStrategy, Component, DestroyRef, inject, Input, OnInit, Type } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { CONSOLE_SIGN_IN_PAGE, ConsoleSignInInputs } from '../../../../../extension-points/console-sign-in-page';
import type { Branding } from '../../../../../service/server-config/branding';
import type { SignInMode } from '../../../../../service/server-config/server-config';

/**
 * Draws the contributed sign-in page of a storage provider's dedicated install
 * (`CONSOLE_SIGN_IN_PAGE`) in place of the login page's own methods.
 *
 * A build without one says so and offers nothing else: the server has no Stream Vessel sign-in, so
 * a Google, GitHub or email button here would lead nowhere.
 */
@Component({
    selector: 'app-console-sign-in-host',
    imports: [NgComponentOutlet],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './console-sign-in-host.component.html',
})
export class ConsoleSignInHostComponent implements OnInit, ConsoleSignInInputs {

    @Input({ required: true }) mode!: SignInMode;
    @Input() branding: Branding | null = null;
    @Input() failed = false;
    @Input() refusal: string | null = null;

    view: 'loading' | 'page' | 'missing' | 'load-failed' = 'loading';
    page: Type<unknown> | null = null;

    private readonly load = inject(CONSOLE_SIGN_IN_PAGE, { optional: true });
    private readonly destroyRef = inject(DestroyRef);

    ngOnInit(): void {
        if (this.load) {
            void this.draw(this.load);
        } else {
            this.view = 'missing';
        }
    }

    private async draw(load: () => Promise<Type<unknown>>): Promise<void> {
        try {
            const page = await load();
            // Drawing the page can start a sign-in, which a login page already left must not do.
            if (this.destroyRef.destroyed) return;
            this.page = page;
            this.view = 'page';
        } catch (error) {
            console.error('The sign-in page could not be loaded', error);
            this.view = 'load-failed';
        }
    }
}
