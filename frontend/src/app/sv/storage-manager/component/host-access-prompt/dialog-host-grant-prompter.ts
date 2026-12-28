import { Injectable, NgZone } from '@angular/core';
import { DialogService } from 'primeng/dynamicdialog';
import { HostGrantPrompter } from '../../service/host-grant-prompter';
import { HostAccessPromptComponent } from './host-access-prompt.component';

@Injectable()
export class DialogHostGrantPrompter extends HostGrantPrompter {
    constructor(private dialogService: DialogService, private zone: NgZone) {
        super();
    }

    prompt(host: string, origins: string[], reason?: string): Promise<boolean> {
        return new Promise<boolean>(resolve => {
            // A relay asks for its source host from outside the Angular zone, and a dialog
            // opened there is not drawn until something else runs change detection.
            const ref = this.zone.run(() => this.dialogService.open(HostAccessPromptComponent, {
                header: 'Permission needed',
                width: '32rem',
                data: { host, origins, reason },
            }));
            ref.onClose.subscribe((granted: boolean) => resolve(!!granted));
        });
    }
}
