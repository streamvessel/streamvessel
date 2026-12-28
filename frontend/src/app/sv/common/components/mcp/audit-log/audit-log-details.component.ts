import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { ClipboardService } from '../../../../../service/clipboard.service';
import { AuditLogEntry } from '../../../service/dto/AuditLog';
import { actionLabel, outcomeOption } from '../../../service/mcp/audit-log-filter';
import { absoluteTime, durationLabel } from '../../../service/mcp/audit-log-time';

/** A value of one row to narrow the log to. */
export interface AuditLogQuickFilter {
    kind: 'action' | 'token' | 'connection' | 'bucket';
    value: string;
}

/** One row of the activity log unfolded: every value whole, to copy, filter by or open. */
@Component({
    selector: 'app-audit-log-details',
    imports: [ButtonModule, TagModule, TooltipModule],
    templateUrl: './audit-log-details.component.html',
    styleUrls: ['./audit-log-details.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
})
export class AuditLogDetailsComponent {
    private readonly clipboard = inject(ClipboardService);

    @Input({ required: true }) entry!: AuditLogEntry;
    @Output() narrow = new EventEmitter<AuditLogQuickFilter>();
    @Output() openFolder = new EventEmitter<AuditLogEntry>();

    get action(): string {
        return actionLabel(this.entry.action);
    }

    get outcomeHint(): string {
        return outcomeOption(this.entry.outcome).hint;
    }

    get localTime(): string {
        return absoluteTime(this.entry.createdAt, 'local');
    }

    get utcTime(): string {
        return absoluteTime(this.entry.createdAt, 'utc');
    }

    get duration(): string {
        return durationLabel(this.entry.durationMs);
    }

    get tokenKindLabel(): string {
        return this.entry.tokenKind === 'OAUTH' ? 'Connected app' : 'MCP token';
    }

    /** A folder can be opened only on a connection the reader still has, and for a bucket row. */
    get canOpenFolder(): boolean {
        return !!this.entry.connectionId && !!this.entry.connectionName && !!this.entry.bucket;
    }

    copy(value: string, what: string): void {
        void this.clipboard.copy(value, `${what} copied`);
    }

    by(kind: AuditLogQuickFilter['kind'], value: string | null): void {
        if (value) this.narrow.emit({ kind, value });
    }
}
