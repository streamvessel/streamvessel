import { Injectable } from '@angular/core';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { GitHubConnectComponent, GitHubConnectData } from './github-connect.component';

/** Module-scoped, like the other dialog openers in SvModule.providers. */
@Injectable()
export class GitHubConnectDialogService {

    constructor(private dialogService: DialogService) {
    }

    open(connection?: GitHubConnectData): DynamicDialogRef {
        return this.dialogService.open(GitHubConnectComponent, {
            header: connection ? 'Sign in to GitHub again' : 'Connect GitHub',
            modal: true,
            width: 'min(520px, 95vw)',
            baseZIndex: 10000,
            data: connection ?? {},
        });
    }
}
