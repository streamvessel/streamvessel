import { Component, Input, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { RippleModule } from 'primeng/ripple';
import { InputTextModule } from 'primeng/inputtext';
import { InvalidServerAddress, ServerAddressService } from '../../../../../service/server-address.service';

/**
 * The server row at the top of the packaged /login card: the server in use, and a form to
 * pick another or go back to the build's own. A change takes effect at once, because every
 * backend URL is read per call.
 */
@Component({
    selector: 'app-server-address',
    // FormsModule for `(ngSubmit)`: see the note on EmailLoginComponent.
    imports: [ReactiveFormsModule, FormsModule, ButtonModule, RippleModule, InputTextModule],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './server-address.component.html'
})
export class ServerAddressComponent implements OnInit {

    /** Set while a provider sign-in runs: it finishes against the server it started on. */
    @Input() locked = false;

    readonly addressControl = new FormControl('', { nonNullable: true });

    editing = false;
    saving = false;
    error = '';

    constructor(private server: ServerAddressService) {
    }

    get currentHost(): string {
        return hostOf(this.server.current);
    }

    get defaultHost(): string {
        return hostOf(this.server.default);
    }

    get onDefault(): boolean {
        return this.server.current === this.server.default;
    }

    ngOnInit(): void {
        this.addressControl.setValue(this.currentHost);
    }

    edit(): void {
        this.addressControl.setValue(this.currentHost);
        this.editing = true;
        this.error = '';
    }

    cancel(): void {
        this.editing = false;
        this.error = '';
    }

    submit(): Promise<void> {
        return this.apply(() => this.server.save(this.addressControl.value));
    }

    useDefault(): Promise<void> {
        return this.apply(() => this.server.useDefault());
    }

    private async apply(change: () => Promise<unknown>): Promise<void> {
        if (this.saving) {
            return;
        }
        this.saving = true;
        this.error = '';
        try {
            await change();
            this.editing = false;
        } catch (e) {
            this.error = e instanceof InvalidServerAddress ? e.message : 'Could not save the server address.';
        } finally {
            this.saving = false;
        }
    }
}

function hostOf(origin: string): string {
    try {
        return new URL(origin).host;
    } catch {
        return origin;
    }
}
