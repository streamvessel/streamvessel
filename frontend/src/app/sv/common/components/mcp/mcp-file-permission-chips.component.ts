import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { TagModule } from 'primeng/tag';
import { McpToken } from '../../service/dto/McpToken';
import { accessNameOf, FilePermissionOption, heldFilePermissionOptions } from '../../service/mcp/mcp-file-permissions';

/**
 * What a key may do with files: its access by name (Read only, Read and write, …), the same words
 * people's access uses, and under it one chip per permission as the detail.
 */
@Component({
    selector: 'app-mcp-file-permission-chips',
    imports: [TagModule],
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        @if (held.length) {
            <div class="access-name" data-testid="mcp-access-name">{{ name }}</div>
        }
        <div class="flex flex-wrap gap-1" data-testid="mcp-file-permissions">
            @for (option of held; track option.value) {
                <p-tag [value]="option.label" severity="secondary" [attr.data-testid]="'mcp-file-permission-' + option.value"></p-tag>
            } @empty {
                <span class="text-500">No file access</span>
            }
        </div>
    `,
    styles: [`
        .access-name { font-weight: 600; color: var(--p-heading-color); margin-bottom: .25rem; }
    `]
})
export class McpFilePermissionChipsComponent {

    @Input({ required: true }) set token(token: McpToken) {
        this.held = heldFilePermissionOptions(token);
        this.name = accessNameOf(token);
    }

    held: FilePermissionOption[] = [];
    name = '';
}
