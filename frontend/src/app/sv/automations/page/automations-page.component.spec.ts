import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ServerConfigState } from '../../../service/server-config/server-config';
import { ServerConfigStateService } from '../../../service/server-config/server-config-state.service';
import { configServing } from '../../../service/server-config/server-features.testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { EMPTY, of } from 'rxjs';
import { DialogService } from 'primeng/dynamicdialog';
import { McpTokenService } from '../../common/service/mcp/mcp-token.service';
import { McpToken } from '../../common/service/dto/McpToken';
import { AutomationApiService } from '../automation-api.service';
import { AutomationDialogService } from '../automation-dialog.service';
import { Automation } from '../automation';
import { automation, page } from '../testing/automation-fixtures';
import { AutomationsPageComponent } from './automations-page.component';
import { spyObj } from '../../../../testing/spy-obj';

describe('AutomationsPageComponent', () => {
    let fixture: ComponentFixture<AutomationsPageComponent>;
    let component: AutomationsPageComponent;
    let api: MockedObject<AutomationApiService>;
    let tokens: MockedObject<McpTokenService>;
    let dialogs: MockedObject<AutomationDialogService>;

    const appToken: McpToken = {
        id: 't-n8n', name: 'n8n', tokenPrefix: 'svmcp_abcdk3Fq', scope: 'READ', automations: 'MANAGE', purpose: 'AUTOMATION',
        createdAt: '2026-10-20T00:00:00Z', lastUsedAt: null, expiresAt: '2099-01-01T00:00:00Z', revokedAt: null,
    };
    const agentReader: McpToken = { ...appToken, id: 't-cursor', name: 'Cursor', automations: 'NONE', purpose: 'AGENT' };
    const invoice = automation({ id: 'w2', name: 'Invoice OCR', kind: 'managed', status: 'active', targetHost: 'acme.app.n8n.cloud',
        createdBy: { type: 'token', name: 'n8n', tokenId: 't-n8n' } });
    const contracts = automation({ id: 'w1', name: 'Contracts to CRM', status: 'pending_approval', targetHost: 'crm.example.org',
        createdBy: { type: 'oauth', name: 'Claude', tokenId: 't-claude' } });
    const old = automation({ id: 'w3', name: 'Old import', status: 'disabled', targetHost: 'old.example.org' });

    async function build(items: Automation[], server?: ServerConfigState): Promise<void> {
        api = spyObj<AutomationApiService>('AutomationApiService', ['list', 'addresses', 'pause', 'resume', 'removeAddress']);
        api.list.mockReturnValue(of(page(items)));
        api.addresses.mockReturnValue(of({ items: [
                { id: 'a1', host: 'old.example.org', approvedAt: '2026-09-01T00:00:00Z', automations: 1, inactiveAutomations: 1 },
            ] }));
        api.pause.mockReturnValue(of(invoice));
        api.removeAddress.mockReturnValue(of({ automationsWaitingForApproval: 1 }));
        tokens = spyObj<McpTokenService>('McpTokenService', ['list', 'revoke']);
        tokens.list.mockReturnValue(of([appToken, agentReader]));
        tokens.revoke.mockReturnValue(of(undefined));
        dialogs = spyObj<AutomationDialogService>('AutomationDialogService', ['openNew', 'newAppToken', 'approve', 'confirm', 'reportError']);
        dialogs.openNew.mockReturnValue(EMPTY);
        dialogs.approve.mockReturnValue(of('approved'));
        dialogs.confirm.mockReturnValue(of(undefined));
        await TestBed.configureTestingModule({
            imports: [AutomationsPageComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: AutomationApiService, useValue: api },
                { provide: McpTokenService, useValue: tokens },
            ]
        })
            .overrideComponent(AutomationsPageComponent, { set: { providers: [
                    { provide: DialogService, useValue: {} },
                    { provide: AutomationDialogService, useValue: dialogs },
                ] } })
            .compileComponents();
        if (server)
            TestBed.inject(ServerConfigStateService).set(server);
        fixture = TestBed.createComponent(AutomationsPageComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`);
    const all = (id: string) => Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${id}"]`)) as HTMLElement[];

    describe('App access, which mints MCP tokens', () => {
        it('is left out where the server does not serve MCP, and loads its tokens once MCP turns on', async () => {
            await build([invoice], configServing({ mcp: false }));
            expect(q('app-access')).toBeNull();
            expect(tokens.list).not.toHaveBeenCalled();

            TestBed.inject(ServerConfigStateService).set(configServing({ mcp: true }));
            fixture.detectChanges();

            expect(tokens.list).toHaveBeenCalled();
            expect(q('app-access')).not.toBeNull();
        });
    });

    it('shows the three ways to start when there is no automation yet', async () => {
        await build([]);
        const empty = q('automations-empty');
        expect(empty.textContent).toContain('No automations yet');
        expect(empty.textContent).toContain('Add the StreamVessel Trigger node');
        expect(empty.textContent).toContain('Choose Automate in Explorer');
        expect(empty.textContent).toContain('Ask your agent');
        expect(q('automations-table')).toBeNull();
    });

    it('lists every automation with its status, attention first as the server sends them', async () => {
        await build([contracts, invoice, old]);
        expect(all('automation-name').map(el => el.textContent!.trim())).toEqual(['Contracts to CRM', 'Invoice OCR', 'Old import']);
        expect(all('automation-status').map(el => el.textContent!.trim()))
            .toEqual(['Needs your approval', 'Active', 'Turned off']);
    });

    it('asks for approval in a banner, and reviews from it', async () => {
        await build([contracts, invoice]);
        expect(q('automations-approval-banner').textContent).toContain('“Contracts to CRM”, set up by Claude, sends new files to');
        (q('automations-review') as HTMLButtonElement).click();
        expect(dialogs.approve).toHaveBeenCalledWith(contracts);
        expect(api.list).toHaveBeenCalledTimes(2);
    });

    it('filters and searches the list it holds', async () => {
        await build([contracts, invoice, old]);
        component.filter = 'inactive';
        component.applyFilter();
        expect(component.rows.map(r => r.a.name)).toEqual(['Old import']);
        component.filter = 'all';
        component.query = 'invoice';
        component.applyFilter();
        expect(component.rows.map(r => r.a.name)).toEqual(['Invoice OCR']);
    });

    it("lists an app's tokens under App access, with the automations each set up", async () => {
        await build([invoice]);
        const rows = all('app-access-row');
        expect(rows.length).toBe(1);
        expect(rows[0].textContent).toContain('List files, Open files · Manage automations');
        expect(rows[0].textContent).toContain('1 automation');
    });

    it('warns that revoking an app deletes the automations it set up', async () => {
        await build([invoice]);
        component.revoke(appToken);
        const data = vi.mocked(dialogs.confirm).mock.lastCall[1];
        expect(data.list).toEqual(['Invoice OCR']);
        expect(data.acceptLabel).toBe('Revoke and delete 1 automation');
        expect(tokens.revoke).toHaveBeenCalledWith('t-n8n');
    });

    it('names the running automations that wait once their address is removed', async () => {
        await build([invoice, automation({ id: 'w9', name: 'Thumbnails', targetHost: 'old.example.org' }),
            automation({ id: 'w10', name: 'Paused one', status: 'paused', targetHost: 'old.example.org' })]);
        component.removeAddress(component.addresses[0]);
        const data = vi.mocked(dialogs.confirm).mock.lastCall[1];
        expect(data.message).toContain('This automation waits until you approve the address again');
        expect(data.list).toEqual(['Thumbnails']);
        expect(data.acceptLabel).toBe('Remove address');
        expect(api.removeAddress).toHaveBeenCalledWith('a1');
    });
});
