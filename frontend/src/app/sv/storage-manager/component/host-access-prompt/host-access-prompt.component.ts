import { Component, ChangeDetectionStrategy } from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { HostPermissions } from '../../../../service/runtime/host-permissions';

type PromptState = 'prime' | 'denied';

@Component({
    selector: 'app-host-access-prompt',
    templateUrl: './host-access-prompt.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class HostAccessPromptComponent {
    state: PromptState = 'prime';
    requesting = false;
    readonly host: string;
    readonly reason: string | undefined;
    private readonly origins: string[];

    constructor(
        private hostPermissions: HostPermissions,
        private ref: DynamicDialogRef,
        config: DynamicDialogConfig,
    ) {
        this.host = config.data.host;
        this.reason = config.data.reason;
        this.origins = config.data.origins;
    }

    // The Allow / Try again click is the user gesture that backs request().
    async allow(): Promise<void> {
        this.requesting = true;
        let granted = false;
        try {
            granted = await this.hostPermissions.request(this.origins);
        } catch {
            this.state = 'denied';
            return;
        } finally {
            this.requesting = false;
        }
        if (granted) {
            this.ref.close(true);
        } else {
            this.state = 'denied';
        }
    }

    cancel(): void {
        this.ref.close(false);
    }
}
