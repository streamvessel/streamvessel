import { Component, DestroyRef, Input, OnInit, ChangeDetectionStrategy, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { CheckboxModule } from 'primeng/checkbox';
import { FilePermission } from '../../service/dto/McpToken';
import {
    FILE_PERMISSION_OPTIONS, FILE_PERMISSION_PRESETS, FilePermissionOption, FilePermissionPreset,
    FilePermissionPresetId, ON_CURRENT_FILE_PERMISSIONS, presetOf, sortedPermissions, unusualSetNote, writesWithoutReplacing
} from '../../service/mcp/mcp-file-permissions';

/**
 * "What it can do with files": four presets and "Choose yourself", which shows the four
 * permissions as switches. Only the set reaches the control. The token dialog, the app-token dialog
 * and the OAuth consent page all use it; on the consent page `offered` is the ceiling the app asked
 * for, and nothing outside it is shown. A caller's hint goes in as content, under the choices.
 */
@Component({
    selector: 'app-mcp-file-permissions',
    imports: [FormsModule, ButtonModule, CheckboxModule],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './mcp-file-permissions.component.html',
    styles: [`
        .perm-segments {
            display: inline-flex;
            flex-wrap: wrap;
            gap: 0.25rem;
            padding: 0.25rem;
            border-radius: var(--border-radius);
            background: var(--p-subtle-background);
            max-width: 100%;
        }
        .perm-segment {
            padding: 0.4rem 0.75rem;
            border: 0;
            border-radius: calc(var(--border-radius) - 2px);
            background: transparent;
            color: var(--text-color-secondary);
            font: inherit;
            font-size: 0.875rem;
            cursor: pointer;
        }
        .perm-segment:hover { color: var(--text-color); }
        .perm-segment:focus-visible { outline: 2px solid var(--p-focus-ring-color); outline-offset: 1px; }
        .perm-segment-on {
            background: var(--p-content-background);
            color: var(--highlight-text-color);
            font-weight: 600;
            box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
        }
    `]
})
export class McpFilePermissionsComponent implements OnInit {

    @Input({ required: true }) control!: FormControl<FilePermission[]>;

    /** The permissions that may be chosen. All four, except on a consent page. */
    @Input() set offered(offered: readonly FilePermission[]) {
        this.offeredPermissions = offered;
        this.presets = FILE_PERMISSION_PRESETS.filter(preset => preset.permissions.every(p => offered.includes(p)));
        this.options = FILE_PERMISSION_OPTIONS.filter(option => offered.includes(option.value));
    }

    /** What is being granted, in the sentences that name it. */
    @Input() credential: 'token' | 'app' = 'token';

    /** Keeps ids apart when two pickers share a page. */
    @Input() idPrefix = 'mcp-permission';

    presets: readonly FilePermissionPreset[] = FILE_PERMISSION_PRESETS;
    options: readonly FilePermissionOption[] = FILE_PERMISSION_OPTIONS;

    /** Worked out when the set or the mode changes, not on every check. */
    activePreset: FilePermissionPresetId | null = null;
    unusualNote: string | null = null;
    createOnly = false;
    empty = false;

    /** True once the user asked for the switches, so a set that matches a preset keeps them open. */
    private choosingYourself = false;
    private offeredPermissions: readonly FilePermission[] = ON_CURRENT_FILE_PERMISSIONS;
    private readonly destroyRef = inject(DestroyRef);

    get chosen(): FilePermission[] { return this.control.value ?? []; }

    ngOnInit(): void {
        // A set no preset names (a consent ceiling such as Write alone and Delete) opens on the switches.
        this.choosingYourself = !presetOf(this.chosen) && !!this.chosen.length;
        this.refresh();
        this.control.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.refresh());
    }

    pickPreset(preset: FilePermissionPreset): void {
        this.choosingYourself = false;
        this.set([...preset.permissions]);
    }

    chooseYourself(): void {
        this.choosingYourself = true;
        this.refresh();
    }

    holds(permission: FilePermission): boolean {
        return this.chosen.includes(permission);
    }

    toggle(permission: FilePermission, on: boolean): void {
        this.set(on ? [...this.chosen, permission] : this.chosen.filter(p => p !== permission));
    }

    private set(permissions: FilePermission[]): void {
        // Never more than was offered, whatever reached this method.
        this.control.setValue(sortedPermissions(permissions.filter(p => this.offeredPermissions.includes(p))));
        this.control.markAsDirty();
    }

    private refresh(): void {
        const chosen = this.chosen;
        this.activePreset = this.choosingYourself ? null : presetOf(chosen);
        this.unusualNote = unusualSetNote(chosen, this.credential);
        this.createOnly = writesWithoutReplacing(chosen);
        this.empty = !chosen.length;
    }
}
