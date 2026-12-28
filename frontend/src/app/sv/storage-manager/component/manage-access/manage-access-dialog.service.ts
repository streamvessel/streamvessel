import { Injectable } from '@angular/core';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ManageAccessComponent, ManageAccessData } from './manage-access.component';
import { AnalyticsService } from '../../../../service/analytics.service';

/** Module-scoped, like the other dialog openers in SvModule.providers. */
@Injectable()
export class ManageAccessDialogService {

    constructor(private dialogService: DialogService, private analytics: AnalyticsService) {
    }

    open(data: ManageAccessData, source: 'connections_list' | 'explorer_menu' | 'sharing_page'): DynamicDialogRef {
        this.analytics.trackManageAccessOpened(source);
        return this.dialogService.open(ManageAccessComponent, {
            header: data.connectionName ? `Share “${data.connectionName}”` : 'Share connection',
            modal: true,
            width: 'min(640px, 95vw)',
            contentStyle: { overflow: 'auto' },
            baseZIndex: 10000,
            data,
        });
    }
}
