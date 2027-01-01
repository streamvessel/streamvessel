import { ComponentFixture, TestBed } from '@angular/core/testing';
import { namedReason } from './named-reason';
import { Component, NO_ERRORS_SCHEMA, ChangeDetectionStrategy } from '@angular/core';
import { ButtonModule } from 'primeng/button';
import { Tooltip, TooltipModule } from 'primeng/tooltip';
import { By } from '@angular/platform-browser';
import { ExplorerActionsComponent } from './explorer-actions.component';
import { DenyTooltipComponent } from '../../../common/components/deny-tooltip/deny-tooltip.component';
import { UploadButtonComponent } from './upload-button.component';
import { FAKE_CAPABILITIES } from '../../connectors/testing/fake-connector';
import { KEY_PLATFORM } from '../../common/keyboard/key-platform';
import { ConnectorCapabilities, effectiveCapabilities } from '../../connectors/capabilities';

// The count is written through a binding: a lifecycle hook reacting to it fires
// only for a bound input, so a bare fixture cannot reproduce the drop to zero.
@Component({
    template: `<app-explorer-actions [caps]="caps" [selectionCount]="count"
                                     (createFolder)="noop()"
                                     (refresh)="noop()"
                                     (copySelected)="noop()"></app-explorer-actions>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class ActionsHostComponent {
    caps = effectiveCapabilities(FAKE_CAPABILITIES, {});
    count = 2;
    noop(): void { }
}

describe('ExplorerActionsComponent', () => {
    let fixture: ComponentFixture<ExplorerActionsComponent>;
    let component: ExplorerActionsComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            declarations: [ExplorerActionsComponent, ActionsHostComponent, DenyTooltipComponent,
                UploadButtonComponent],
            imports: [ButtonModule, TooltipModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [{ provide: KEY_PLATFORM, useValue: 'other' }],
        }).compileComponents();
        fixture = TestBed.createComponent(ExplorerActionsComponent);
        component = fixture.componentInstance;
        component.caps = effectiveCapabilities(FAKE_CAPABILITIES, {});
        // Non-zero by default: every row-scoped control is greyed at zero, and the
        // capability tests below read a control's enabled state.
        component.selectionCount = 3;
    });

    function countButtons(testId: string): number {
        return fixture.debugElement.queryAll(By.css(`[data-testid="${testId}"]`)).length;
    }

    it('hides every button when no outputs are bound', () => {
        fixture.detectChanges();
        for (const id of ['action-open', 'action-download', 'action-create-folder', 'action-copy', 'action-cut', 'action-paste', 'action-refresh', 'action-search', 'action-share', 'action-delete', 'action-import-from-drive', 'action-rename']) {
            expect(countButtons(id), id).toBe(0);
        }
    });

    it('greys Paste until the clipboard has something to paste', () => {
        component.pasteSelected.subscribe(() => { });
        component.pasteAvailable = false;
        fixture.detectChanges();
        expect(isDisabled('action-paste'), 'empty clipboard').toBe(true);

        component.pasteAvailable = true;
        fixture.detectChanges();
        expect(isDisabled('action-paste'), 'filled clipboard').toBe(false);
    });

    // Inside an archive no grant would make them work, so they are absent rather than greyed.
    it('leaves out Upload, New folder, Import and Paste where the place takes no writes', () => {
        component.upload.subscribe(() => { });
        component.createFolder.subscribe(() => { });
        component.importFromDrive.subscribe(() => { });
        component.pasteSelected.subscribe(() => { });
        component.refresh.subscribe(() => { });
        component.driveAvailable = true;
        fixture.detectChanges();
        for (const id of ['action-upload', 'action-create-folder', 'action-import-from-drive', 'action-paste']) {
            expect(countButtons(id), `${id} where writable`).toBe(1);
        }

        component.writableHere = false;
        fixture.detectChanges();
        for (const id of ['action-upload', 'action-create-folder', 'action-import-from-drive', 'action-paste']) {
            expect(countButtons(id), id).toBe(0);
        }
        expect(countButtons('action-refresh')).toBe(1);
        expect(fixture.debugElement.queryAll(By.css('.explorer-actions-divider')).length, 'no rule left behind the absent group').toBe(0);
    });

    it('shows only the bound buttons (observed === true)', () => {
        component.refresh.subscribe(() => { });
        component.shareSelected.subscribe(() => { });
        fixture.detectChanges();
        expect(countButtons('action-refresh')).toBe(1);
        expect(countButtons('action-share')).toBe(1);
        expect(countButtons('action-delete')).toBe(0);
    });

    it('offers Show deleted only where it is offered, pressed while on, and says which way it turns', () => {
        component.showDeletedChange.subscribe(() => { });
        fixture.detectChanges();
        expect(countButtons('action-show-deleted')).toBe(0);

        const turned: boolean[] = [];
        component.showDeletedChange.subscribe(on => turned.push(on));
        component.showDeletedOffered = true;
        fixture.detectChanges();
        const button = () => fixture.nativeElement.querySelector('[data-testid="action-show-deleted"] button') as HTMLElement;
        expect(button().getAttribute('aria-pressed')).toBe('false');
        button().click();
        expect(turned).toEqual([true]);

        component.showDeleted = true;
        fixture.detectChanges();
        expect(button().getAttribute('aria-pressed')).toBe('true');
        button().click();
        expect(turned).toEqual([true, false]);
    });

    it('says on Azure what Show deleted depends on, since it may list nothing', () => {
        component.showDeletedChange.subscribe(() => { });
        component.showDeletedOffered = true;
        component.versioningUnknown = true;
        fixture.detectChanges();

        const tooltip = fixture.debugElement.query(By.css('[data-testid="action-show-deleted"]')).injector.get(Tooltip);
        expect(tooltip.content).toContain('none unless the Azure storage account keeps or kept versions');
    });

    it('offers Show hidden items only where it is offered, pressed while on, and says which way it turns', () => {
        const turned: boolean[] = [];
        component.showHiddenChange.subscribe(on => turned.push(on));
        fixture.detectChanges();
        expect(countButtons('action-show-hidden')).toBe(0);

        component.showHiddenOffered = true;
        fixture.detectChanges();
        const button = () => fixture.nativeElement.querySelector('[data-testid="action-show-hidden"] button') as HTMLElement;
        expect(button().getAttribute('aria-label')).toBe('Show hidden items');
        expect(button().getAttribute('aria-pressed')).toBe('false');
        button().click();
        expect(turned).toEqual([true]);

        component.showHidden = true;
        fixture.detectChanges();
        expect(button().getAttribute('aria-label')).toBe('Hide hidden items');
        expect(button().getAttribute('aria-pressed')).toBe('true');
        button().click();
        expect(turned).toEqual([true, false]);
    });

    it('calls the primary control what the view names it, shown and spoken', () => {
        component.upload.subscribe(() => { });
        component.uploadLabel = 'Add files';
        fixture.detectChanges();

        const upload = fixture.nativeElement.querySelector('[data-testid="explorer-upload-btn"] button') as HTMLElement;
        expect(upload.textContent!.trim()).toBe('Add files');
        expect(upload.getAttribute('aria-label')).toBe('Add files');
    });

    it('emits search when the search button is clicked, with disabled forwarded', () => {
        const seen: void[] = [];
        component.searchRequested.subscribe(() => seen.push(undefined as void));
        component.searchDisabled = true;
        fixture.detectChanges();
        const btn = fixture.debugElement.query(By.css('[data-testid="action-search"] button'));
        expect(btn.nativeElement.disabled).toBe(true);
        component.searchDisabled = false;
        fixture.detectChanges();
        fixture.debugElement.query(By.css('[data-testid="action-search"] button')).nativeElement.click();
        expect(seen.length).toBe(1);
    });

    // On a phone the tap that opens search leaves its tooltip up, with no pointer to leave
    // the button: it sat over the dialog and stayed after it closed.
    it('puts the search tooltip away when the search dialog opens and when it closes', () => {
        component.searchRequested.subscribe(() => undefined);
        fixture.detectChanges();
        const tooltip = fixture.debugElement.query(By.css('[data-testid="action-search"]')).injector.get(Tooltip);
        const deactivate = vi.spyOn(tooltip, 'deactivate');

        component.searchOpen = true;
        component.searchOpen = true;
        expect(deactivate).toHaveBeenCalledTimes(1);

        component.searchOpen = false;
        expect(deactivate).toHaveBeenCalledTimes(2);
    });

    // Every control is *ngIf="<output>.observed && ...", so an unsubscribed output is
    // indistinguishable from a hidden button. Subscribe before counting anything.
    function bind(...outputs: string[]): void {
        outputs.forEach(output => component[output].subscribe(() => { }));
    }

    const DENY_REASON = 'You have read only access to invoices';
    const SELECTION_DENY_REASON = 'You have read only access to the selected items';

    function render(canWriteHere: boolean, canDeleteSelection: boolean) {
        component.canWriteHere = canWriteHere;
        component.canDeleteSelection = canDeleteSelection;
        component.locationDenyReason = DENY_REASON;
        component.selectionDenyReason = SELECTION_DENY_REASON;
        bind('upload', 'createFolder', 'cutSelected', 'pasteSelected', 'deleteSelected');
        component.pasteAvailable = true;
        fixture.detectChanges();
    }

    /** The explanation a control actually carries, or null while it carries none. */
    function reasonOn(testid: string): string | null {
        const button = fixture.nativeElement.querySelector(`[data-testid="${testid}"] button`);
        expect(button, `${testid} must render at every access level`).not.toBeNull();
        return (button.closest('[data-testid="deny-tooltip"]') as HTMLElement)
            ?.getAttribute('data-deny') ?? null;
    }

    /** A denied control is greyed, never withheld — so it must be there to be read. */
    function isDisabled(testid: string): boolean {
        const button = fixture.nativeElement
            .querySelector(`[data-testid="${testid}"] button`) as HTMLButtonElement;
        expect(button, `${testid} must render at every access level`).not.toBeNull();
        return button.disabled;
    }

    it('enables every gated button at full access', () => {
        render(true, true);
        expect(isDisabled('action-upload'), 'upload').toBe(false);
        expect(isDisabled('action-create-folder'), 'create-folder').toBe(false);
        expect(isDisabled('action-cut'), 'cut').toBe(false);
        expect(isDisabled('action-paste'), 'paste').toBe(false);
        expect(isDisabled('action-delete'), 'delete').toBe(false);
    });

    // Upload only: what reads, changes or shares can never work there, so it is left out, not greyed.
    it('shows only the ways to add files where the user may only upload', () => {
        component.uploadOnly = true;
        render(true, false);
        for (const id of ['action-create-folder', 'action-cut', 'action-delete', 'action-rename', 'action-copy', 'action-share', 'action-search', 'action-refresh']) {
            expect(countButtons(id), id).toBe(0);
        }
        expect(countButtons('action-upload')).toBe(1);
        expect(countButtons('action-paste')).toBe(1);
    });

    it('greys the location actions without write access, leaving the selection ones alone', () => {
        render(false, true);
        expect(isDisabled('action-upload'), 'upload').toBe(true);
        expect(isDisabled('action-create-folder'), 'create-folder').toBe(true);
        expect(isDisabled('action-paste'), 'paste').toBe(true);
        expect(isDisabled('action-cut'), 'cut is selection-scoped').toBe(false);
        expect(isDisabled('action-delete'), 'delete is selection-scoped').toBe(false);
    });

    it('greys Cut and Delete without delete access, leaving the location ones alone', () => {
        render(true, false);
        expect(isDisabled('action-delete'), 'delete').toBe(true);
        expect(isDisabled('action-cut'), 'cut').toBe(true);
        expect(isDisabled('action-upload'), 'upload is location-scoped').toBe(false);
        expect(isDisabled('action-create-folder'), 'create-folder is location-scoped').toBe(false);
        expect(isDisabled('action-paste'), 'paste is location-scoped').toBe(false);
    });

    // A selection can be denied where the folder is not — tick a READ row in a FULL folder —
    // so a Cut and Delete reading the location's reason grey out saying nothing.
    it('explains each greyed control from the level that caused it', () => {
        render(true, false);

        expect(reasonOn('action-delete'), 'delete').toBe(namedReason('Delete', SELECTION_DENY_REASON));
        expect(reasonOn('action-cut'), 'cut').toBe(namedReason('Cut', SELECTION_DENY_REASON));
        expect(reasonOn('action-upload'), 'upload is permitted here').toBeNull();
        expect(reasonOn('action-create-folder'), 'new folder is permitted').toBeNull();
    });

    it('explains the location controls from the location level', () => {
        render(false, true);

        expect(reasonOn('action-upload'), 'upload').toBe(namedReason('Upload', DENY_REASON));
        expect(reasonOn('action-create-folder'), 'new folder').toBe(namedReason('New folder', DENY_REASON));
        expect(reasonOn('action-paste'), 'paste').toBe(namedReason('Paste', DENY_REASON));
        expect(reasonOn('action-cut'), 'cut is permitted').toBeNull();
        expect(reasonOn('action-delete'), 'delete is permitted').toBeNull();
    });

    // .p-disabled sets pointer-events:none on the control and everything under it, so a
    // tooltip bound there never fires — the reason has to hang off an ancestor.
    it('explains a greyed control from a wrapper outside the disabled subtree', () => {
        render(false, true);

        const button = fixture.nativeElement.querySelector('[data-testid="action-create-folder"] button');
        const wrapper = button.closest('[data-testid="deny-tooltip"]') as HTMLElement;

        expect(wrapper, 'the reason must hang off a wrapper').not.toBeNull();
        expect(wrapper.getAttribute('data-deny')).toBe(namedReason('New folder', DENY_REASON));
        expect(wrapper.closest('.p-disabled'), 'a wrapper inside .p-disabled would never see the pointer').toBeNull();
    });

    // Each control now keeps its own tooltip at all times, which is only safe because a
    // reason and a live control cannot coexist: .p-disabled kills the pointer events the
    // control's tooltip listens for, so exactly one of the two can ever open. A reason on
    // an enabled control would put both on screen at once on a single mouseenter.
    it('never explains a control that still works', () => {
        bind('upload', 'createFolder', 'pasteSelected', 'searchRequested', 'open', 'download', 'copySelected', 'cutSelected', 'shareSelected', 'deleteSelected');
        component.locationDenyReason = DENY_REASON;
        component.selectionDenyReason = SELECTION_DENY_REASON;

        component.driveAvailable = true;

        // Paste and Search carry the only reasons that answer to something other than the
        // permission and the selection, so both of their terms are exercised here.
        for (const state of [
            { canWriteHere: true, canDeleteSelection: true, selectionCount: 0,
                pasteAvailable: false, searchDisabled: true },
            { canWriteHere: false, canDeleteSelection: false, selectionCount: 0,
                pasteAvailable: true, searchDisabled: false },
            { canWriteHere: true, canDeleteSelection: false, selectionCount: 2,
                pasteAvailable: true, searchDisabled: true },
            { canWriteHere: false, canDeleteSelection: true, selectionCount: 2,
                pasteAvailable: false, searchDisabled: false },
        ]) {
            Object.assign(component, state);
            fixture.detectChanges();

            const explained = fixture.nativeElement
                .querySelectorAll('[data-testid="deny-tooltip"][data-deny]');
            expect(explained.length, `${JSON.stringify(state)}: nothing explained`).toBeGreaterThan(0);
            for (const wrapper of explained) {
                const control = wrapper.querySelector('button') as HTMLButtonElement;
                expect(control.disabled, `${wrapper.getAttribute('data-deny')} on a live control`).toBe(true);
            }
        }

        // And the other half of the rule: everything usable, so nothing is explained.
        Object.assign(component, {
            canWriteHere: true, canDeleteSelection: true, selectionCount: 2,
            pasteAvailable: true, searchDisabled: false,
        });
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelectorAll('[data-testid="deny-tooltip"][data-deny]').length, 'a live control needs no explanation').toBe(0);
    });

    function capsWith(overrides: Partial<ConnectorCapabilities>) {
        return effectiveCapabilities({ ...FAKE_CAPABILITIES, ...overrides }, {});
    }

    it('hides Download when the connector cannot download', () => {
        component.download.subscribe();
        component.caps = capsWith({ download: false });
        fixture.detectChanges();

        expect(countButtons('action-download')).toBe(0);
    });

    it('hides Share unless the connector shares by presigned URL', () => {
        component.shareSelected.subscribe();
        component.caps = capsWith({ share: 'permissions' });
        fixture.detectChanges();

        expect(countButtons('action-share')).toBe(0);
    });

    it('hides Share for folders alone where only pre-signed links are left', () => {
        component.shareSelected.subscribe();
        component.selectionHasFile = false;
        component.canManageAccess = false;
        fixture.detectChanges();

        expect(countButtons('action-share')).toBe(0);
    });

    it('hides Open when the connector cannot view', () => {
        component.open.subscribe();
        component.caps = capsWith({ view: false });
        fixture.detectChanges();

        expect(countButtons('action-open')).toBe(0);
    });

    it('hides Search when the connector cannot search', () => {
        component.searchRequested.subscribe();
        component.caps = capsWith({ search: 'none' });
        fixture.detectChanges();

        expect(countButtons('action-search')).toBe(0);
    });

    it('hides Copy, Cut and Delete when the connector withholds them', () => {
        component.copySelected.subscribe();
        component.cutSelected.subscribe();
        component.deleteSelected.subscribe();
        component.caps = capsWith({ copy: false, move: false, delete: false });
        fixture.detectChanges();

        expect(countButtons('action-copy'), 'copy').toBe(0);
        expect(countButtons('action-cut'), 'cut').toBe(0);
        expect(countButtons('action-delete'), 'delete').toBe(0);
    });

    it('names Delete "Move to trash" where the connector trashes', () => {
        component.deleteSelected.subscribe();
        component.caps = capsWith({ trash: true });
        fixture.detectChanges();

        const button: HTMLElement = fixture.nativeElement.querySelector('[data-testid="action-delete"] button');
        expect(button.getAttribute('aria-label')).toBe('Move to trash');
    });

    it('shows a bound action the connector supports', () => {
        component.download.subscribe();
        fixture.detectChanges();

        expect(countButtons('action-download')).toBe(1);
    });

    it('greys the row actions when nothing is selected, and keeps them on screen', () => {
        bind('createFolder', 'refresh', 'open', 'download', 'copySelected', 'deleteSelected');
        component.selectionCount = 0;
        fixture.detectChanges();

        expect(isDisabled('action-create-folder'), 'create-folder').toBe(false);
        expect(isDisabled('action-refresh'), 'refresh').toBe(false);
        expect(isDisabled('action-open'), 'open').toBe(true);
        expect(isDisabled('action-download'), 'download').toBe(true);
        expect(isDisabled('action-copy'), 'copy').toBe(true);
        expect(isDisabled('action-delete'), 'delete').toBe(true);
    });

    // A greyed control with nothing to say is the one wrong answer: pointer events are off,
    // so the wrapper is the only thing left that can explain itself.
    it('says why a row action is greyed when nothing is selected', () => {
        bind('open', 'download', 'copySelected', 'cutSelected', 'deleteSelected');
        component.selectionCount = 0;
        fixture.detectChanges();

        const labels = { 'action-open': 'Open', 'action-download': 'Download', 'action-copy': 'Copy',
            'action-cut': 'Cut', 'action-delete': 'Delete' };
        for (const [id, label] of Object.entries(labels)) {
            expect(reasonOn(id), id).toBe(`${label}: select a file or folder first.`);
        }
    });

    // With nothing ticked the selection falls back to the folder, so a read-only folder has
    // to explain Cut and Delete before a first row is ever ticked.
    it('prefers the access reason over the selection prompt', () => {
        bind('cutSelected', 'deleteSelected');
        component.selectionCount = 0;
        component.canDeleteSelection = false;
        component.selectionDenyReason = SELECTION_DENY_REASON;
        fixture.detectChanges();

        expect(reasonOn('action-cut'), 'cut').toBe(namedReason('Cut', SELECTION_DENY_REASON));
        expect(reasonOn('action-delete'), 'delete').toBe(namedReason('Delete', SELECTION_DENY_REASON));
    });

    it('drops the divider ahead of the row actions when none of them render', () => {
        const divider = () => fixture.nativeElement
            .querySelectorAll('.explorer-actions-divider').length;

        bind('createFolder', 'refresh', 'copySelected');
        fixture.detectChanges();
        expect(divider(), 'one before Refresh, one before Copy').toBe(2);

        component.caps = { ...component.caps, copy: false };
        fixture.detectChanges();
        expect(divider(), 'Copy withheld, so its divider goes too').toBe(1);
    });

    it('enables the row actions once rows are selected', () => {
        bind('open', 'download', 'copySelected', 'deleteSelected');
        component.selectionCount = 2;
        fixture.detectChanges();

        expect(isDisabled('action-open'), 'open').toBe(false);
        expect(isDisabled('action-download'), 'download').toBe(false);
        expect(isDisabled('action-copy'), 'copy').toBe(false);
        expect(isDisabled('action-delete'), 'delete').toBe(false);
    });

    it('adds the row actions when rows are selected', () => {
        bind('createFolder', 'refresh', 'open', 'download', 'copySelected', 'deleteSelected');
        fixture.detectChanges();

        expect(countButtons('action-open'), 'open').toBe(1);
        expect(countButtons('action-download'), 'download').toBe(1);
        expect(countButtons('action-copy'), 'copy').toBe(1);
        expect(countButtons('action-delete'), 'delete').toBe(1);
        expect(countButtons('action-create-folder'), 'create-folder').toBe(1);
        expect(countButtons('action-refresh'), 'refresh').toBe(1);
    });

    // The anchoring decision's only guard: the folder group must stay put, or a
    // control the user was reaching for moves the moment a row is ticked.
    it('keeps the folder actions ahead of the row actions', () => {
        bind('upload', 'createFolder', 'pasteSelected', 'refresh', 'searchRequested', 'open', 'download', 'copySelected', 'cutSelected', 'shareSelected', 'deleteSelected');
        component.pasteAvailable = true;
        fixture.detectChanges();

        const ids = Array.from(fixture.nativeElement.querySelectorAll('[data-testid^="action-"]') as NodeListOf<HTMLElement>).map(el => el.getAttribute('data-testid'));

        // Exact order, not pairwise indexOf: a pairwise check passes as -1 < n for an absent control.
        expect(ids).toEqual([
            'action-upload', 'action-create-folder', 'action-paste', 'action-refresh', 'action-search',
            'action-open', 'action-download', 'action-copy', 'action-cut', 'action-share', 'action-delete',
        ]);
    });

    it('uses the count to gate actions without rendering status text in the toolbar', () => {
        bind('copySelected');
        component.selectionCount = 2;
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="action-copy"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="explorer-selection-count"]')).toBeNull();
    });

    it('marks delete as the destructive action', () => {
        bind('deleteSelected');
        fixture.detectChanges();

        const del = fixture.nativeElement.querySelector('[data-testid="action-delete"] button');

        expect(del, 'the delete button must be rendered').not.toBeNull();
        expect(del.className).toContain('p-button-danger');
    });

    // Refresh clears the selection and survives it, so a toolbar that grabs focus
    // when the count hits zero sends the user's next Enter to New folder.
    it('leaves focus where it is when the selection clears', () => {
        const host = TestBed.createComponent(ActionsHostComponent);
        host.detectChanges();
        const refresh = host.nativeElement.querySelector('[data-testid="action-refresh"] button') as HTMLElement;
        refresh.focus();
        expect(document.activeElement, 'precondition: focus starts on Refresh').toBe(refresh);

        host.componentInstance.count = 0;
        host.detectChanges();

        expect(document.activeElement).toBe(refresh);
    });
    // SvModule sets CUSTOM_ELEMENTS_SCHEMA and this spec NO_ERRORS_SCHEMA, so deleting the
    // button's markup outright leaves every other test here green.
    describe('Use with AI apps', () => {
        beforeEach(() => {
            vi.spyOn(component['server'], 'shown').mockImplementation(feature => feature === 'mcp');
            vi.spyOn(component['features'], 'isEnabled').mockReturnValue(false);
            component.useWithAi.subscribe();
        });

        it('is offered on a connection on the account, and emits', () => {
            const seen: void[] = [];
            component.useWithAi.subscribe(() => seen.push(undefined as void));
            component.accountConnection = true;
            fixture.detectChanges();

            expect(countButtons('action-ai')).toBe(1);
            fixture.debugElement.query(By.css('[data-testid="action-ai"] button')).nativeElement.click();
            expect(seen.length).toBe(1);
        });

        it.each([
            ['on a connection kept on this device', false, true],
            ['where the server runs no MCP', true, false],
        ])('is not offered %s', (_, accountConnection, mcp) => {
            vi.mocked(component['server'].shown).mockImplementation(feature => mcp && feature === 'mcp');
            component.accountConnection = accountConnection;
            component.canManageAccess = false;
            fixture.detectChanges();

            expect(countButtons('action-ai')).toBe(0);
        });
    });

    describe('Import from Google Drive', () => {

        beforeEach(() => { component.importFromDrive.subscribe(() => { }); });

        it('is withheld from a build that cannot reach Drive', () => {
            component.sendToDrive.subscribe(() => { });
            component.driveAvailable = false;
            fixture.detectChanges();

            expect(countButtons('action-import-from-drive')).toBe(0);
            expect(countButtons('action-send-to-drive')).toBe(0);
        });

        it('is offered when the build can reach Drive', () => {
            component.driveAvailable = true;
            fixture.detectChanges();

            expect(countButtons('action-import-from-drive')).toBe(1);
        });

        // It writes, so it follows Upload rather than the read-only Drive send button.
        it('is greyed rather than hidden where the folder cannot be written to', () => {
            component.driveAvailable = true;
            component.canWriteHere = false;
            fixture.detectChanges();

            const button = fixture.debugElement
                .query(By.css('[data-testid="action-import-from-drive"] button'));
            expect(button.nativeElement.disabled).toBe(true);
        });

        it('offers Send alongside Import when the build can reach Drive', () => {
            component.sendToDrive.subscribe(() => { });
            component.driveAvailable = true;
            fixture.detectChanges();

            expect(countButtons('action-import-from-drive')).toBe(1);
            expect(countButtons('action-send-to-drive')).toBe(1);
        });

        it('is offered with no selection, because the picker chooses the source', () => {
            component.driveAvailable = true;
            component.selectionCount = 0;
            fixture.detectChanges();

            expect(countButtons('action-import-from-drive')).toBe(1);
        });
    });

    describe('Rename', () => {
        it('is enabled for exactly one item', () => {
            bind('renameSelected');
            component.selectionCount = 1;
            fixture.detectChanges();

            expect(isDisabled('action-rename')).toBe(false);
            expect(reasonOn('action-rename')).toBeNull();
        });

        it('asks for one item when there are none or several', () => {
            bind('renameSelected');
            for (const count of [0, 3]) {
                component.selectionCount = count;
                fixture.detectChanges();

                expect(isDisabled('action-rename'), `${count}`).toBe(true);
                expect(reasonOn('action-rename'), `${count}`).toBe(namedReason('Rename', 'Select one item to rename.'));
            }
        });

        it('says why the one selected item cannot be renamed', () => {
            bind('renameSelected');
            component.selectionCount = 1;
            component.renameDenyReason = 'You have read only access to the folder it is in';
            fixture.detectChanges();

            expect(isDisabled('action-rename')).toBe(true);
            expect(reasonOn('action-rename')).toBe(namedReason('Rename', 'You have read only access to the folder it is in'));
        });

        it('is hidden where the connector cannot rename', () => {
            bind('renameSelected');
            component.caps = effectiveCapabilities({ ...FAKE_CAPABILITIES, rename: false }, {});
            fixture.detectChanges();

            expect(countButtons('action-rename')).toBe(0);
        });

        it('emits when clicked', () => {
            let seen = 0;
            component.renameSelected.subscribe(() => seen++);
            component.selectionCount = 1;
            fixture.detectChanges();

            (fixture.nativeElement.querySelector('[data-testid="action-rename"] button') as HTMLButtonElement).click();

            expect(seen).toBe(1);
        });
    });

    it('names the key in the tooltips of buttons that have one', () => {
        bind('renameSelected', 'open');
        fixture.detectChanges();
        const tooltip = (id: string) => fixture.debugElement
            .query(By.css(`[data-testid="${id}"]`)).injector.get(Tooltip).content;
        expect(tooltip('action-rename')).toBe('Rename the selected item (F2)');
        expect(tooltip('action-open')).toBe('Preview the selected file');
    });

    it('leaves the folder keys out where they act on another folder', () => {
        bind('createFolder', 'pasteSelected');
        const tooltip = (id: string) => fixture.debugElement
            .query(By.css(`[data-testid="${id}"]`)).injector.get(Tooltip).content;
        fixture.detectChanges();
        expect(tooltip('action-create-folder')).toBe('New folder here (Alt+N)');
        fixture.componentRef.setInput('folderKeys', false);
        fixture.detectChanges();
        expect(tooltip('action-create-folder')).toBe('New folder here');
        expect(tooltip('action-paste')).toBe('Paste into this folder');
    });

    // The host is the budget: as wide as the toolbar row leaves it. Here it is sized by hand.
    describe('folding into More', () => {
        const EVERY_OUTPUT = ['upload', 'createFolder', 'pasteSelected', 'refresh', 'searchRequested', 'open', 'download',
            'copySelected', 'cutSelected', 'renameSelected', 'shareSelected', 'deleteSelected'];

        // The fold is decided a microtask after the check that drew the controls, and
        // drawn by the check after that.
        async function settle(): Promise<void> {
            fixture.detectChanges();
            await Promise.resolve();
            fixture.detectChanges();
        }

        async function renderAt(width: number): Promise<void> {
            bind(...EVERY_OUTPUT);
            (fixture.nativeElement as HTMLElement).style.width = `${width}px`;
            await settle();
        }

        it('keeps every control on a row wide enough for them', async () => {
            await renderAt(2000);
            expect(countButtons('action-more')).toBe(0);
            expect(countButtons('action-share')).toBe(1);
            expect(component.moreItems).toEqual([]);
        });

        it('folds the controls the row has no width for, first to fold first, and offers them in the menu', async () => {
            await renderAt(360);

            expect(countButtons('action-more'), 'the More button').toBe(1);
            // Upload never folds; what folds comes off the front of FOLD_ORDER.
            expect(countButtons('action-upload'), 'upload').toBe(1);
            expect(countButtons('action-open'), 'open').toBe(0);
            expect(countButtons('action-share'), 'share').toBe(0);
            const folded = component.moreItems.filter(item => !item.separator).map(item => item.state['testid']);
            expect(folded).toContain('action-open');
            expect(folded).toContain('action-share');
            // In row order, not fold order, so the menu reads like the row it stands for.
            expect(folded.indexOf('action-open')).toBeLessThan(folded.indexOf('action-share'));
            // What is on the row is not in the menu, and nothing is lost between them.
            const onRow = Array.from(fixture.nativeElement.querySelectorAll('[data-testid^="action-"]'))
                .map(el => (el as HTMLElement).dataset['testid']).filter(id => id !== 'action-more');
            expect([...onRow, ...folded].sort()).toEqual(['action-copy', 'action-create-folder', 'action-cut',
                'action-delete', 'action-download', 'action-open', 'action-paste', 'action-refresh', 'action-rename',
                'action-search', 'action-share', 'action-upload']);
            // No row ends on a rule, and the row never overflows its budget.
            const host = fixture.nativeElement as HTMLElement;
            expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
        });

        it('greys a folded entry exactly as it would the button, and says why', async () => {
            component.selectionCount = 0;
            await renderAt(360);
            const open = component.moreItems.find(item => item.state?.['testid'] === 'action-open')!;
            expect(open.disabled).toBe(true);
            expect(open.tooltipOptions?.tooltipLabel, 'the menu shows the label beside it').toBe('Select a file or folder first.');
            expect(open.styleClass).toContain('sv-menu-item-denied');

            component.selectionCount = 1;
            await settle();
            const again = component.moreItems.find(item => item.state?.['testid'] === 'action-open')!;
            expect(again.disabled).toBe(false);
            expect(again.tooltipOptions).toBeUndefined();
        });

        it('runs the folded control from its menu entry', async () => {
            let opened = 0;
            component.open.subscribe(() => opened++);
            await renderAt(360);
            component.moreItems.find(item => item.state?.['testid'] === 'action-open')!.command!({});
            expect(opened).toBe(1);
        });

        it('brings the controls back as the row widens', async () => {
            await renderAt(360);
            expect(countButtons('action-open')).toBe(0);
            (fixture.nativeElement as HTMLElement).style.width = '2000px';
            // The resize lands through ResizeObserver, which the fixture cannot await; the
            // same layout runs when the control set is re-keyed.
            component.foldable = false;
            await settle();
            component.foldable = true;
            await settle();
            expect(countButtons('action-open')).toBe(1);
            expect(countButtons('action-more')).toBe(0);
        });

        // A tree-table with long connection and bucket names leaves the actions no width at
        // all. That is a full row, not an unrendered one: everything that can fold, folds.
        it('folds everything foldable when the row leaves it no width', async () => {
            await renderAt(0);
            expect(countButtons('action-more')).toBe(1);
            expect(countButtons('action-upload')).toBe(1);
            expect(countButtons('action-delete')).toBe(0);
            expect(countButtons('action-create-folder')).toBe(0);
        });

        const words = (id: string) =>
            ((fixture.nativeElement as HTMLElement).querySelector(`[data-testid="${id}"] .p-button-label`)?.textContent ?? '').trim();
        const spoken = (id: string) =>
            (fixture.nativeElement as HTMLElement).querySelector(`[data-testid="${id}"] button`)!.getAttribute('aria-label');

        it('shows the most used controls\' words where the row has room for them', async () => {
            await renderAt(2000);
            await settle();

            expect(words('action-create-folder')).toBe('New folder');
            expect(words('action-copy')).toBe('Copy');
            expect(words('action-cut')).toBe('Cut');
            expect(words('action-delete')).toBe('Delete');
            // The rest stay icons, and every one keeps its name and its hover text.
            expect(words('action-refresh')).toBe('');
            expect(spoken('action-refresh')).toBe('Refresh');
            expect(spoken('action-delete')).toBe('Delete');
            expect(countButtons('action-more')).toBe(0);
        });

        it('drops the words before it folds a control', async () => {
            await renderAt(2000);
            await settle();
            const host = fixture.nativeElement as HTMLElement;
            // Wide enough for every icon, not for the words beside them.
            const drawn = Math.max(...Array.from(host.children).map(child => child.getBoundingClientRect().right))
                - host.getBoundingClientRect().left;
            const iconsOnly = drawn - 60;
            host.style.width = `${iconsOnly}px`;
            component.foldable = false;
            await settle();
            component.foldable = true;
            await settle();
            await settle();

            expect(words('action-copy')).toBe('');
            expect(spoken('action-copy')).toBe('Copy');
            expect(countButtons('action-more')).toBe(0);
        });

        it('shows no words where the row scrolls instead', async () => {
            component.foldable = false;
            await renderAt(2000);

            expect(words('action-copy')).toBe('');
        });

        it('never folds where the row scrolls instead (foldable off)', async () => {
            component.foldable = false;
            await renderAt(360);
            expect(countButtons('action-more')).toBe(0);
            expect(countButtons('action-share')).toBe(1);
        });
    });

});
