import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { of, Subject, throwError } from 'rxjs';
import { Confirmation, ConfirmationService, MessageService } from 'primeng/api';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { LogAgentsComponent } from './log-agents.component';
import { LogAgentService } from '../../service/log-agents/log-agent.service';
import { LogAgentOpener } from '../../service/log-agents/log-agent-opener.service';
import { CreatedLogAgent, LogAgent, LogAgentSecret } from '../../service/dto/LogAgent';
import { S3BackendConnectionService } from '../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { ClipboardService } from '../../../../service/clipboard.service';
import { S3Connection } from '../../../storage-manager/service/dto/S3Connection';
import { spyObj } from '../../../../../testing/spy-obj';

describe('LogAgentsComponent', () => {

    const secret = (id: string, expiresAt: string | null = null): LogAgentSecret => ({ id, createdAt: '2026-10-01T10:00:00Z', expiresAt, lastUsedAt: null });

    function agent(overrides: Partial<LogAgent> = {}): LogAgent {
        return {
            id: 'ag1', clientId: 'sva_1', name: 'web', connectionId: 'c1', bucket: 'logs', prefix: 'agents/',
            folder: 'agents/ag1/',
            createdAt: '2026-10-01T10:00:00Z', revokedAt: null, secrets: [secret('s1')],
            instances: [{ name: 'host-a', firstSeenAt: '2026-10-02T10:00:00Z', lastSeenAt: '2026-10-20T10:00:00Z' }],
            ...overrides
        };
    }

    let fixture: ComponentFixture<LogAgentsComponent>;
    let component: LogAgentsComponent;
    let service: MockedObject<LogAgentService>;
    let opener: MockedObject<LogAgentOpener>;
    let dialogs: MockedObject<DialogService>;
    let confirmations: MockedObject<ConfirmationService>;
    let messages: MockedObject<MessageService>;

    function el(testId: string): HTMLElement | null {
        return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    }

    /** Accepts the confirmation the last action asked for. */
    function accept(): Confirmation {
        const confirmation = vi.mocked(confirmations.confirm).mock.lastCall[0];
        confirmation.accept!();
        return confirmation;
    }

    async function create(agents: LogAgent[] = [agent()]): Promise<void> {
        service.list.mockReturnValue(of(agents));
        fixture = TestBed.createComponent(LogAgentsComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    }

    beforeEach(async () => {
        service = spyObj<LogAgentService>('LogAgentService', ['list', 'create', 'addSecret', 'deleteSecret', 'revoke']);
        opener = spyObj<LogAgentOpener>('LogAgentOpener', ['open']);
        opener.open.mockReturnValue(of('opened'));
        dialogs = spyObj<DialogService>('DialogService', ['open']);
        // <p-confirmDialog>'s constructor subscribes to requireConfirmation$.
        confirmations = spyObj<ConfirmationService>('ConfirmationService', ['confirm'], { requireConfirmation$: new Subject<any>().asObservable() });
        messages = spyObj<MessageService>('MessageService', ['add']);
        const connections = spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['getConnections']);
        connections.getConnections.mockReturnValue(of([{ connectionId: 'c1', connectionName: 'Prod' } as S3Connection]));

        await TestBed.configureTestingModule({
            imports: [LogAgentsComponent, NoopAnimationsModule],
            providers: [
                { provide: LogAgentService, useValue: service },
                { provide: MessageService, useValue: messages },
                { provide: S3BackendConnectionService, useValue: connections },
                { provide: ClipboardService, useValue: spyObj<ClipboardService>('ClipboardService', ['copy']) }
            ]
        })
            .overrideComponent(LogAgentsComponent, { set: { providers: [
                    { provide: DialogService, useValue: dialogs },
                    { provide: ConfirmationService, useValue: confirmations },
                    { provide: LogAgentOpener, useValue: opener }
                ] } })
            .compileComponents();
    });

    it('lists each agent with its place, client id, secrets and instances', async () => {
        await create();

        expect(fixture.nativeElement.querySelectorAll('[data-testid="log-agent-row"]').length).toBe(1);
        expect(el('log-agent-place')?.textContent).toContain('Prod');
        expect(el('log-agent-place')?.textContent).toContain('logs/agents/ag1/');
        expect(fixture.nativeElement.textContent).toContain('sva_1');
        expect(el('log-agent-secrets')?.textContent).toContain('last used never');
        expect(el('log-agent-secrets')?.textContent).toContain('no expiry');
        expect(el('log-agent-instances')?.textContent).toContain('host-a');
    });

    it('says when there are none', async () => {
        await create([]);
        expect(el('log-agent-empty')).not.toBeNull();
    });

    it('offers a retry when the list fails', async () => {
        service.list.mockReturnValue(throwError(() => ({ status: 500 })));
        fixture = TestBed.createComponent(LogAgentsComponent);
        fixture.detectChanges();
        expect(el('log-agent-load-failed')).not.toBeNull();
        expect(el('log-agent-empty')).toBeNull();
    });

    it('shows the new secret once the dialog creates the agent', async () => {
        await create([]);
        const closed = new Subject<CreatedLogAgent | undefined>();
        dialogs.open.mockReturnValue({ onClose: closed, close: () => undefined } as unknown as DynamicDialogRef);

        el('log-agent-new')!.click();
        closed.next({ agent: agent(), clientId: 'sva_1', clientSecret: 'svas_new' });
        fixture.detectChanges();

        expect(el('log-agent-revealed-secret')?.textContent).toContain('svas_new');
        expect(el('log-agent-revealed-client-id')?.textContent).toContain('sva_1');
        expect(service.list).toHaveBeenCalledTimes(2);
    });

    it('shows nothing when the dialog is cancelled', async () => {
        await create([]);
        const closed = new Subject<CreatedLogAgent | undefined>();
        dialogs.open.mockReturnValue({ onClose: closed, close: () => undefined } as unknown as DynamicDialogRef);

        el('log-agent-new')!.click();
        closed.next(undefined);
        fixture.detectChanges();

        expect(el('log-agent-secret-banner')).toBeNull();
    });

    it('adds a second secret and shows it as a rotation', async () => {
        await create();
        service.addSecret.mockReturnValue(of({ secret: secret('s2'), clientSecret: 'svas_second' }));

        el('log-agent-add-secret-ag1')!.click();
        fixture.detectChanges();

        expect(service.addSecret).toHaveBeenCalledTimes(1);

        expect(service.addSecret).toHaveBeenCalledWith('ag1');
        expect(el('log-agent-revealed-secret')?.textContent).toContain('svas_second');
        expect(el('log-agent-rotation-note')).not.toBeNull();
    });

    // Two answers would each overwrite the banner, hiding one live secret for good.
    it('mints one secret for a double click', async () => {
        await create([agent({ secrets: [] })]);
        const answer = new Subject<{
            secret: LogAgentSecret;
            clientSecret: string;
        }>();
        service.addSecret.mockReturnValue(answer);

        component.addSecret(component.agents[0]);
        component.addSecret(component.agents[0]);
        fixture.detectChanges();

        expect(service.addSecret).toHaveBeenCalledTimes(1);
        expect((el('log-agent-add-secret-ag1') as HTMLButtonElement).disabled).toBe(true);
        answer.next({ secret: secret('s2'), clientSecret: 'svas_second' });
        expect(component.addingSecretFor).toBeNull();
    });

    // The server refuses a third live secret.
    it('offers no third secret while two are live', async () => {
        await create([agent({ secrets: [secret('s1'), secret('s2')] })]);
        expect(el('log-agent-add-secret-ag1')).toBeNull();
    });

    it('counts an expired secret out of the two', async () => {
        await create([agent({ secrets: [secret('s1'), secret('s2', '2020-01-01T00:00:00Z')] })]);
        expect(el('log-agent-add-secret-ag1')).not.toBeNull();
    });

    it('deletes a secret once confirmed, warning when it is the last', async () => {
        await create();
        service.deleteSecret.mockReturnValue(of(undefined));

        el('log-agent-delete-secret-s1')!.click();
        const confirmation = accept();

        expect(confirmation.message).toContain('only secret');
        expect(service.deleteSecret).toHaveBeenCalledTimes(1);
        expect(service.deleteSecret).toHaveBeenCalledWith('ag1', 's1');
    });

    // A revoked secret left on screen invites a copy that can no longer work.
    it('drops the revealed secret when the agent is revoked', async () => {
        await create([]);
        service.addSecret.mockReturnValue(of({ secret: secret('s2'), clientSecret: 'svas_second' }));
        service.list.mockReturnValue(of([agent()]));
        component.load();
        fixture.detectChanges();
        el('log-agent-add-secret-ag1')!.click();
        fixture.detectChanges();
        expect(component.revealed).not.toBeNull();

        service.revoke.mockReturnValue(of(undefined));
        el('log-agent-revoke-ag1')!.click();
        accept();
        fixture.detectChanges();

        expect(service.revoke).toHaveBeenCalledTimes(1);

        expect(service.revoke).toHaveBeenCalledWith('ag1');
        expect(el('log-agent-secret-banner')).toBeNull();
    });

    // The create response names no secret id; a revoke of another agent must not read as a match.
    it('keeps a new agent secret on screen while another agent is revoked', async () => {
        await create([agent({ id: 'ag2', name: 'old' })]);
        const closed = new Subject<CreatedLogAgent | undefined>();
        dialogs.open.mockReturnValue({ onClose: closed, close: () => undefined } as unknown as DynamicDialogRef);
        el('log-agent-new')!.click();
        closed.next({ agent: agent({ secrets: [] }), clientId: 'sva_1', clientSecret: 'svas_new' });
        fixture.detectChanges();

        service.revoke.mockReturnValue(of(undefined));
        el('log-agent-revoke-ag2')!.click();
        accept();
        fixture.detectChanges();

        expect(el('log-agent-revealed-secret')?.textContent).toContain('svas_new');
    });

    it('keeps a revoked agent listed with nothing to change on it', async () => {
        await create([agent({ revokedAt: '2026-10-19T00:00:00Z' })]);
        expect(el('log-agent-revoke-ag1')).toBeNull();
        expect(el('log-agent-add-secret-ag1')).toBeNull();
        expect(el('log-agent-delete-secret-s1')).toBeNull();
        // Its logs are still in the bucket.
        expect(el('log-agent-open-ag1')).not.toBeNull();
    });

    it('warns when a revoke finds the agent already gone', async () => {
        await create();
        service.revoke.mockReturnValue(throwError(() => ({ status: 404 })));
        el('log-agent-revoke-ag1')!.click();
        accept();
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Agent not found' }));
    });

    it('opens the agent folder in the explorer', async () => {
        await create();
        el('log-agent-open-ag1')!.click();
        expect(opener.open).toHaveBeenCalledTimes(1);
        expect(opener.open).toHaveBeenCalledWith(expect.objectContaining({ id: 'ag1' }));
    });

    it('says so when the agent connection is gone', async () => {
        await create();
        opener.open.mockReturnValue(of('connectionGone'));
        el('log-agent-open-ag1')!.click();
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Connection not found' }));
    });
});
