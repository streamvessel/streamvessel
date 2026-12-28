import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { ButtonModule } from 'primeng/button';
import { McpFilePermissionChipsComponent } from '../../../common/components/mcp/mcp-file-permission-chips.component';
import { McpToken } from '../../../common/service/dto/McpToken';
import { shareScopeLabel } from '../../common/share-scope';
import { AiShareRow, removesPlaceOnly } from './ai-share-row-model';

/** The Shared access page's AI apps rows: one place a key or app reaches per row. */
@Component({
    selector: 'app-ai-share-list',
    imports: [TableModule, TagModule, ButtonModule, DatePipe, McpFilePermissionChipsComponent],
    templateUrl: './ai-share-list.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['./ai-share-list.component.scss'],
})
export class AiShareListComponent {

    @Input() rows: AiShareRow[] = [];
    @Input() busyTokenIds: ReadonlySet<string> = new Set<string>();
    @Output() revoke = new EventEmitter<AiShareRow>();
    /** Takes the row's place off a key or app that reaches more. */
    @Output() removePlace = new EventEmitter<AiShareRow>();

    readonly removesPlace = removesPlaceOnly;

    readonly scopeLabel = shareScopeLabel;

    /** Types the row template's context, which PrimeNG leaves as `any`. */
    asRow(row: AiShareRow): AiShareRow {
        return row;
    }

    /** What the permission chips read: they take a token, and use only these two fields. */
    permissionsOf(row: AiShareRow): McpToken {
        return { filePermissions: row.filePermissions, scope: row.scope } as McpToken;
    }

    isBusy(row: AiShareRow): boolean {
        return this.busyTokenIds.has(row.tokenId);
    }
}
