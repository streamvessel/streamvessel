import { Component, DestroyRef, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { DynamicDialogRef } from 'primeng/dynamicdialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { LogAgentService } from '../../service/log-agents/log-agent.service';
import { CreateLogAgentRequest } from '../../service/dto/LogAgent';
import { McpPlacesComponent } from '../mcp/mcp-places.component';

// Mirrors the server's @NotBlank, which Validators.required does not: '   ' passes it.
function notBlank(control: AbstractControl): ValidationErrors | null {
    return control.value?.trim() ? null : { required: true };
}

@Component({
    selector: 'app-create-log-agent',
    imports: [ReactiveFormsModule, ButtonModule, InputTextModule, McpPlacesComponent],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './create-log-agent.component.html'
})
export class CreateLogAgentComponent {

    @ViewChild(McpPlacesComponent, { static: true }) placeField: McpPlacesComponent;

    submitting = false;
    submitFailed = false;

    private readonly destroyRef = inject(DestroyRef);

    form = this.formBuilder.nonNullable.group({
        name: ['', [Validators.required, notBlank, Validators.maxLength(100)]]
    });

    constructor(private formBuilder: FormBuilder,
                private ref: DynamicDialogRef,
                private agents: LogAgentService) {
    }

    submit(): void {
        if (this.submitting) return;
        const place = this.placeField.placeForRequest();
        if (!this.form.valid || !place?.bucket) {
            this.form.markAllAsTouched();
            return;
        }
        const request: CreateLogAgentRequest = {
            name: this.form.getRawValue().name.trim(),
            connectionId: place.connectionId,
            bucket: place.bucket,
            ...(place.keyPrefix ? { prefix: place.keyPrefix } : {})
        };

        // The dialog creates so its mask holds the page still until the secret is in hand.
        this.submitting = true;
        this.submitFailed = false;
        this.agents.create(request)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: created => this.ref.close(created),
                error: () => { this.submitting = false; this.submitFailed = true; }
            });
    }

    cancel(): void {
        this.ref.close();
    }
}
