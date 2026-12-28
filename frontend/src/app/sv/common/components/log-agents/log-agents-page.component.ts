import { Component, DestroyRef, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ButtonModule } from 'primeng/button';
import { AuthService } from '../../../../service/auth.service';
import { LogAgentsComponent } from './log-agents.component';

/**
 * Log agents have their own page because they are their own server feature
 * (`logIngest`): switching MCP off must not take them away. Signed out, it invites sign-in.
 */
@Component({
    selector: 'app-log-agents-page',
    imports: [ButtonModule, LogAgentsComponent],
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        @if (signedIn) {
            <app-log-agents></app-log-agents>
        } @else {
            <div class="card" data-testid="log-agents-signed-out">
                <div class="flex flex-column align-items-center text-center gap-3 py-4 px-3 mx-auto" style="max-width: 32rem;">
                    <i class="pi pi-file text-3xl text-primary"></i>
                    <h5 class="m-0 text-xl">Send logs into your own bucket</h5>
                    <p class="m-0 text-color-secondary line-height-3">
                        A log agent uploads logs into one folder of a connection on your Stream Vessel Cloud
                        account. Sign in to create one.
                    </p>
                    <button pButton type="button" label="Sign in" icon="pi pi-sign-in"
                            data-testid="log-agents-sign-in" (click)="signIn()"></button>
                </div>
            </div>
        }
    `,
})
export class LogAgentsPageComponent {

    signedIn = false;

    private readonly auth = inject(AuthService);

    constructor() {
        this.auth.signedIn$.pipe(takeUntilDestroyed(inject(DestroyRef)))
            .subscribe(signedIn => this.signedIn = signedIn);
    }

    signIn(): void {
        this.auth.login('/log-agents', 'log_agents');
    }
}
