import type { Mock, MockedObject } from 'vitest';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { ConfirmationService, MessageService } from 'primeng/api';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { McpAccessComponent } from './mcp-access.component';
import { AuthService } from '../../../../service/auth.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { McpTokenService } from '../../service/mcp/mcp-token.service';
import { McpSettingsService } from '../../service/mcp/mcp-settings.service';
import { McpTrustedRedirectService } from '../../service/mcp/mcp-trusted-redirect.service';
import { McpToken } from '../../service/dto/McpToken';
import { CreatedMcpToken } from '../../service/dto/CreatedMcpToken';
import { S3BackendConnectionService } from '../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { S3Connection } from '../../../storage-manager/service/dto/S3Connection';
import { FeaturesService } from '../../../../service/features.service';
import { LogAgentService } from '../../service/log-agents/log-agent.service';
import { LogAgentOpener } from '../../service/log-agents/log-agent-opener.service';
import { LogAgentsComponent } from '../log-agents/log-agents.component';
import { AutomationApiService } from '../../../automations/automation-api.service';
import { spyObj } from '../../../../../testing/spy-obj';
import { FolderOpener } from '../../../storage-manager/service/folder-opener.service';

const automationApiStub = {
    list: () => of({ items: [], counts: { all: 0, attention: 0, inactive: 0 }, page: 0, size: 100, total: 0 }),
};

// The audit switch's own spec covers it; here it only has to render without a backend.
const settings = { get: () => of({ auditLogEnabled: true }), setAuditLog: () => of({ auditLogEnabled: true }) };

const created: CreatedMcpToken = { id: 'a2', name: 'ci', scope: 'READ', token: 'svmcp_new' };

function token(overrides: Partial<McpToken> = {}): McpToken {
    return {
        id: 'a1', name: 'laptop', tokenPrefix: 'svmcp_8Kj2mQxR', scope: 'READ',
        createdAt: '2026-08-01T00:00:00Z', lastUsedAt: null, expiresAt: null, revokedAt: null,
        ...overrides
    };
}

describe('McpAccessComponent', () => {

    let fixture: ComponentFixture<McpAccessComponent>;
    let component: McpAccessComponent;
    let tokens: MockedObject<McpTokenService>;
    let dialogs: MockedObject<DialogService>;
    let confirmations: MockedObject<ConfirmationService>;
    let messages: MockedObject<MessageService>;
    let auth: any;
    let analytics: MockedObject<AnalyticsService>;
    let connections: MockedObject<S3BackendConnectionService>;
    let opener: MockedObject<FolderOpener>;

    beforeEach(async () => {
        opener = spyObj<FolderOpener>('FolderOpener', ['open']);
        opener.open.mockReturnValue(of('opened' as const));
        tokens = spyObj<McpTokenService>('McpTokenService', ['list', 'create', 'revoke']);
        dialogs = spyObj<DialogService>('DialogService', ['open']);
        messages = spyObj<MessageService>('MessageService', ['add']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackSignInPromptShown', 'trackSignInPromptClicked']);

        // <p-confirmDialog>'s constructor subscribes to requireConfirmation$;
        // without it every detectChanges() throws.
        confirmations = spyObj<ConfirmationService>('ConfirmationService', ['confirm'], { requireConfirmation$: new Subject<any>().asObservable() });

        tokens.list.mockReturnValue(of([token()]));
        connections = spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['getConnections']);
        connections.getConnections.mockReturnValue(of([{ connectionId: 'c1', connectionName: 'Prod' } as S3Connection]));
        auth = {
            signedIn$: new BehaviorSubject<boolean>(true),
            isUserLoggedIn: () => of(true),
            sessionChanged: vi.fn(),
            login: vi.fn()
        };

        await TestBed.configureTestingModule({
            // NoopAnimationsModule is required: p-accordionTab binds [@tabContent] on an
            // unconditionally rendered div, so without it detectChanges() throws NG05105.
            imports: [McpAccessComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: McpTokenService, useValue: tokens },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: AutomationApiService, useValue: automationApiStub },
                { provide: McpSettingsService, useValue: settings },
                { provide: McpTrustedRedirectService, useValue: { list: () => of([]) } },
                { provide: MessageService, useValue: messages },
                { provide: ConfirmationService, useValue: confirmations },
                { provide: AuthService, useValue: auth },
                { provide: AnalyticsService, useValue: analytics },
                { provide: S3BackendConnectionService, useValue: connections }
            ]
        })
            .overrideComponent(McpAccessComponent, { set: { providers: [
                    { provide: DialogService, useValue: dialogs },
                    { provide: ConfirmationService, useValue: confirmations },
                    { provide: FolderOpener, useValue: opener }
                ] } })
            .compileComponents();

        fixture = TestBed.createComponent(McpAccessComponent);
        component = fixture.componentInstance;
    });

    function dialogClosingWith(value: unknown): MockedObject<DynamicDialogRef> {
        return spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close'], { onClose: of(value) });
    }

    // A page of whole-account tokens names no connection, so it has no use for the list.
    it('does not load connections when no token is scoped', () => {
        fixture.detectChanges();
        expect(connections.getConnections).not.toHaveBeenCalled();
        expect(component.connectionNames).toBeNull();
    });

    // A connected app limited on the consent screen names its connections the same way.
    it('loads connection names for a scoped connected app, and hands them to its list', () => {
        tokens.list.mockReturnValue(of([token({ kind: 'OAUTH', tokenPrefix: null, scopes: [{ connectionId: 'c1' }] })]));
        fixture.detectChanges();
        expect(connections.getConnections).toHaveBeenCalledWith(true);
        expect(component.connectionNames).toEqual({ c1: 'Prod' });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-token-reach"]').textContent).toContain('Prod');
    });

    it('loads connection names, shared ones included, once a token is scoped', () => {
        tokens.list.mockReturnValue(of([token({ scopes: [{ connectionId: 'c1' }] })]));
        fixture.detectChanges();
        component.load();
        expect(connections.getConnections).toHaveBeenCalledWith(true);
        expect(component.connectionNames).toEqual({ c1: 'Prod' });
    });

    // A connection can be added, renamed or removed in another tab between loads.
    it('refreshes the names with every load that lists a scoped token', () => {
        tokens.list.mockReturnValue(of([token({ scopes: [{ connectionId: 'c1' }] })]));
        fixture.detectChanges();
        component.load();
        expect(component.connectionNames).toEqual({ c1: 'Prod' });

        connections.getConnections.mockReturnValue(of([{ connectionId: 'c1', connectionName: 'Renamed' } as S3Connection]));
        component.load();

        expect(component.connectionNames).toEqual({ c1: 'Renamed' });
    });

    // Until the refresh answers, a connection the old map lacks is unknown, not "Unavailable".
    it('does not hold stale names over a refresh for a connection they lack', () => {
        tokens.list.mockReturnValue(of([token({ scopes: [{ connectionId: 'c1' }] })]));
        fixture.detectChanges();
        component.load();

        connections.getConnections.mockReturnValue(new Subject<S3Connection[]>().asObservable());
        tokens.list.mockReturnValue(of([token({ scopes: [{ connectionId: 'c1' }] }), token({ id: 'a9', scopes: [{ connectionId: 'c9' }] })]));
        component.load();

        expect(component.connectionNames).toBeNull();
    });

    it('keeps the names over a refresh when they still cover every scoped connection', () => {
        tokens.list.mockReturnValue(of([token({ scopes: [{ connectionId: 'c1' }] })]));
        fixture.detectChanges();
        component.load();

        connections.getConnections.mockReturnValue(new Subject<S3Connection[]>().asObservable());
        component.load();

        expect(component.connectionNames).toEqual({ c1: 'Prod' });
    });

    it('drops names it can no longer vouch for when the refresh fails', () => {
        tokens.list.mockReturnValue(of([token({ scopes: [{ connectionId: 'c1' }] })]));
        fixture.detectChanges();
        component.load();
        connections.getConnections.mockReturnValue(throwError(() => ({ status: 500 })));
        component.load();
        expect(component.connectionNames).toBeNull();
    });

    it('loads tokens on init', () => {
        fixture.detectChanges();
        expect(tokens.list).toHaveBeenCalled();
        expect(component.personalTokens.length).toBe(1);
    });

    // CreatedMcpTokenDto has no tokenPrefix and no createdAt, so a synthesised row
    // would render half-empty. Refetch instead.
    it('refetches rather than appending after a successful create', () => {
        fixture.detectChanges();
        tokens.list.mockClear();
        tokens.list.mockReturnValue(of([token(), token({ id: 'a2' })]));
        dialogs.open.mockReturnValue(dialogClosingWith(created));

        component.openCreate();

        expect(tokens.list).toHaveBeenCalled();
        expect(component.personalTokens.length).toBe(2);
    });

    it('shows the plaintext inline after create', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));

        component.openCreate();
        fixture.detectChanges();

        expect(component.newToken).toBe('svmcp_new');
        const revealed = fixture.nativeElement.querySelector('[data-testid="mcp-revealed-token"]');
        expect(revealed.textContent).toContain('svmcp_new');
    });

    it('passes the expiry the server chose to the banner', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith({ ...created, expiresAt: '2026-12-23T10:00:00Z' }));

        component.openCreate();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="mcp-new-token-expiry"]')).not.toBeNull();
        component.dismissNewToken();
        expect(component.newTokenExpiresAt).toBeNull();
    });

    it('does not open a second dialog to reveal the plaintext', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));

        component.openCreate();

        expect(dialogs.open).toHaveBeenCalledTimes(1);
    });

    // Two kits at once would duplicate every data-testid.
    it('renders exactly one connect kit while the banner is up', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));

        component.openCreate();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelectorAll('[data-testid="mcp-snippet-claude-code"]').length).toBe(1);
    });

    it('takes the banner\'s kit away when the banner is dismissed', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));
        component.openCreate();
        fixture.detectChanges();

        component.dismissNewToken();
        fixture.detectChanges();

        expect(component.newToken).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-revealed-token"]')).toBeNull();
        // A returning user's kit is behind Connect an AI app, not on the page.
        expect(fixture.nativeElement.querySelectorAll('[data-testid="mcp-snippet-claude-code"]').length).toBe(0);
    });

    it('highlights the new token\'s row until the banner is dismissed', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));

        component.openCreate();
        expect(component.newTokenId).toBe('a2');

        component.dismissNewToken();
        expect(component.newTokenId).toBeNull();
    });

    // The dialog mints; the page must not fire a second request off the same close.
    it('does not mint from the page', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));

        component.openCreate();

        expect(tokens.create).not.toHaveBeenCalled();
    });

    it('shows no banner when the create dialog is dismissed', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(undefined));

        component.openCreate();
        fixture.detectChanges();

        expect(component.newToken).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-revealed-token"]')).toBeNull();
    });

    // A second mint overwrites newToken, and the first plaintext is unrecoverable
    // while its token stays live on the backend.
    it('blocks a second mint until the revealed token is dismissed', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));

        component.openCreate();
        fixture.detectChanges();
        const button = fixture.nativeElement.querySelector('[data-testid="mcp-new-token"]');
        expect(button.disabled).toBe(true);

        component.dismissNewToken();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-new-token"]').disabled).toBe(false);
    });

    it('opens the create dialog as non-closable', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(undefined));

        component.openCreate();

        // Escape calls close() with no argument regardless of `closable`, which would
        // abort an in-flight mint and discard the only copy of the plaintext.
        expect(vi.mocked(dialogs.open).mock.calls[0][1].closable).toBe(false);
        expect(vi.mocked(dialogs.open).mock.calls[0][1].closeOnEscape).toBe(false);
    });

    describe('connected apps', () => {

        const el = (testId: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);

        const oauth = (overrides: Partial<McpToken> = {}) => token({ id: 'o1', name: 'Claude', tokenPrefix: null, kind: 'OAUTH', ...overrides });

        it('lists keys and apps in one list, each marked for what it is', () => {
            tokens.list.mockReturnValue(of([token(), oauth(), token({ id: 'a3', kind: 'PERSONAL' })]));
            fixture.detectChanges();

            expect(component.personalTokens.map(t => t.id)).toEqual(['a1', 'a3']);
            expect(component.connectedApps.map(t => t.id)).toEqual(['o1']);
            expect(component.activeTokens.map(t => t.id)).toEqual(['a1', 'o1', 'a3']);
            const kinds = [...fixture.nativeElement.querySelectorAll('[data-testid="mcp-token-kind"]')]
                .map((tag: Element) => tag.textContent!.trim());
            expect(kinds).toEqual(['Key', 'Signs in', 'Key']);
            expect(el('mcp-revoke-o1')!.textContent).toContain('Disconnect');
            expect(el('mcp-revoke-a1')!.textContent).toContain('Revoke');
        });

        // A backend older than OAuth sends no kind; every row it lists is a personal token.
        it('reads a row with no kind as a key', () => {
            fixture.detectChanges();

            expect(component.personalTokens.length).toBe(1);
            expect(el('mcp-token-kind')!.textContent!.trim()).toBe('Key');
        });

        it('folds expired and revoked keys and apps away under their own count', () => {
            tokens.list.mockReturnValue(of([
                token(), oauth({ revokedAt: '2026-08-02T00:00:00Z' }),
                token({ id: 'a4', expiresAt: '2020-01-01T00:00:00Z' })
            ]));
            fixture.detectChanges();

            expect(component.activeTokens.map(t => t.id)).toEqual(['a1']);
            const folded = el('mcp-inactive')!;
            expect(folded.tagName).toBe('DETAILS');
            expect((folded as HTMLDetailsElement).open).toBe(false);
            expect(folded.querySelector('summary')!.textContent).toContain('Expired and revoked (2)');
            expect(folded.querySelectorAll('[data-testid="mcp-token-row"]').length).toBe(2);
            expect(folded.querySelector('[data-testid^="mcp-revoke-"]')).toBeNull();
        });

        it('revokes a connected app through the same endpoint as a token', () => {
            tokens.list.mockReturnValue(of([oauth()]));
            fixture.detectChanges();
            tokens.revoke.mockReturnValue(of(void 0));
            confirmations.confirm.mockImplementation((options: any) => { options.accept(); return confirmations; });

            el('mcp-revoke-o1')!.click();

            expect(vi.mocked(confirmations.confirm).mock.lastCall[0].header).toContain('Claude');
            expect(tokens.revoke).toHaveBeenCalledWith('o1');
        });

        // The card never calls a connection a token, and neither does its 404.
        it('says a connection, not a token, was not found when revoking an app 404s', () => {
            tokens.list.mockReturnValue(of([oauth()]));
            fixture.detectChanges();
            tokens.revoke.mockReturnValue(throwError(() => ({ status: 404 })));
            confirmations.confirm.mockImplementation((options: any) => { options.accept(); return confirmations; });

            component.confirmRevoke('o1');

            expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Connection not found' }));
        });
    });

    it('names the token in the revoke confirmation, and makes Revoke the red button', () => {
        fixture.detectChanges();

        component.confirmRevoke('a1');

        const options = vi.mocked(confirmations.confirm).mock.lastCall[0];
        expect(options.header).toBe('Revoke laptop?');
        expect(options.acceptButtonStyleClass).toBe('p-button-danger');
        expect(options.rejectButtonStyleClass).toBe('p-button-text');
    });

    it('heads the page AI apps, keeps the setup steps behind one button once something is set up, and folds Advanced', () => {
        fixture.detectChanges();
        const page: HTMLElement = fixture.nativeElement;

        expect(page.querySelector('[data-testid="mcp-heading"]')!.textContent).toContain('AI apps');
        expect(page.textContent).toContain('Apps that can reach your storage over MCP.');
        expect(page.querySelector('[data-testid="mcp-doors"]')).toBeNull();
        expect(page.querySelector('[data-testid="mcp-connect-card"]')).toBeNull();
        expect(page.querySelectorAll('[data-testid="mcp-snippet-claude-code"]').length).toBe(0);

        (page.querySelector('[data-testid="mcp-connect-open"]') as HTMLElement).click();
        fixture.detectChanges();

        expect(component.connectOpen).toBe(true);
        expect(document.querySelectorAll('[data-testid="mcp-snippet-claude-code"]').length).toBe(1);
        component.connectOpen = false;
        fixture.detectChanges();

        // The activity log and trusted addresses fold under Advanced.
        const advanced: HTMLDetailsElement = page.querySelector('[data-testid="mcp-advanced"]')!;
        expect(advanced.open).toBe(false);
        expect(advanced.querySelector('[data-testid="mcp-audit-settings"]')).not.toBeNull();
        expect(advanced.querySelector('[data-testid="mcp-trusted-redirects"]')).not.toBeNull();
    });

    it('closes the connect dialog before the key dialog opens from it', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(undefined));
        component.openConnect();

        component.createFromKit();

        expect(component.connectOpen).toBe(false);
        expect(dialogs.open).toHaveBeenCalled();
    });

    it('opens a place of a key in the explorer', () => {
        tokens.list.mockReturnValue(of([token({ scopes: [{ connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' }] })]));
        fixture.detectChanges();

        (fixture.nativeElement.querySelector('[data-testid="mcp-token-place-open"]') as HTMLElement).click();

        expect(opener.open).toHaveBeenCalledWith('c1', 'media', 'team/', { includeShared: true });
    });

    it('says so when the place\'s connection is gone', () => {
        opener.open.mockReturnValue(of('connectionGone' as const));
        fixture.detectChanges();

        component.openPlace({ connectionId: 'gone', bucket: 'media' });

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Connection not found' }));
    });

    it('offers the two ways in on a first visit, and the sign-in door shows the sign-in steps', () => {
        tokens.list.mockReturnValue(of([]));
        fixture.detectChanges();

        const doors = fixture.nativeElement.querySelector('[data-testid="mcp-doors"]');
        expect(doors.textContent).toContain('I use ChatGPT or Claude');
        fixture.nativeElement.querySelector('[data-testid="mcp-door-signin"]').click();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="mcp-oauth-callout"]')).not.toBeNull();
    });

    it('opens the create dialog from the token door', () => {
        tokens.list.mockReturnValue(of([]));
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(undefined));

        fixture.nativeElement.querySelector('[data-testid="mcp-door-token"]').click();

        expect(dialogs.open).toHaveBeenCalled();
    });

    it('announces a new token through a live region that was already on the page', () => {
        fixture.detectChanges();
        const announcer: HTMLElement = fixture.nativeElement.querySelector('[data-testid="mcp-announcer"]');
        expect(announcer.getAttribute('aria-live')).toBe('polite');
        dialogs.open.mockReturnValue(dialogClosingWith(created));

        component.openCreate();
        fixture.detectChanges();

        expect(announcer.textContent).toContain('Key created');
        component.dismissNewToken();
        fixture.detectChanges();
        expect(announcer.textContent!.trim()).toBe('');
    });

    it('revokes only after the confirmation is accepted', () => {
        fixture.detectChanges();
        tokens.revoke.mockReturnValue(of(void 0));
        confirmations.confirm.mockImplementation((options: any) => { options.accept(); return confirmations; });

        component.confirmRevoke('a1');

        expect(tokens.revoke).toHaveBeenCalledWith('a1');
    });

    it('toasts and refetches when revoke 404s', () => {
        fixture.detectChanges();
        tokens.revoke.mockReturnValue(throwError(() => ({ status: 404 })));
        confirmations.confirm.mockImplementation((options: any) => { options.accept(); return confirmations; });
        tokens.list.mockClear();

        component.confirmRevoke('a1');

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
        expect(tokens.list).toHaveBeenCalled();
    });

    // The banner still offers working install links for a credential the backend just killed.
    it('clears the banner when the revealed token is revoked', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));
        component.openCreate();
        tokens.revoke.mockReturnValue(of(void 0));
        confirmations.confirm.mockImplementation((options: any) => { options.accept(); return confirmations; });

        component.confirmRevoke('a2');
        fixture.detectChanges();

        expect(component.newToken).toBeNull();
        expect(component.newTokenId).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-revealed-token"]')).toBeNull();
    });

    it('clears the banner when revoking the revealed token 404s', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));
        component.openCreate();
        tokens.revoke.mockReturnValue(throwError(() => ({ status: 404 })));
        confirmations.confirm.mockImplementation((options: any) => { options.accept(); return confirmations; });

        component.confirmRevoke('a2');

        expect(component.newToken).toBeNull();
    });

    it('leaves the banner up when a different token is revoked', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));
        component.openCreate();
        tokens.revoke.mockReturnValue(of(void 0));
        confirmations.confirm.mockImplementation((options: any) => { options.accept(); return confirmations; });

        component.confirmRevoke('a1');
        fixture.detectChanges();

        expect(component.newToken).toBe('svmcp_new');
        expect(component.newTokenId).toBe('a2');
    });

    // A revoke that may not have happened must not take the only copy of the plaintext with it.
    it('keeps the banner up when revoking the revealed token fails with a non-404', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(dialogClosingWith(created));
        component.openCreate();
        tokens.revoke.mockReturnValue(throwError(() => ({ status: 500 })));
        confirmations.confirm.mockImplementation((options: any) => { options.accept(); return confirmations; });

        component.confirmRevoke('a2');

        expect(component.newToken).toBe('svmcp_new');
    });

    it('toasts a generic error and refetches when revoke fails with a non-404', () => {
        fixture.detectChanges();
        tokens.revoke.mockReturnValue(throwError(() => ({ status: 500 })));
        confirmations.confirm.mockImplementation((options: any) => { options.accept(); return confirmations; });
        tokens.list.mockClear();

        component.confirmRevoke('a1');

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
        expect(tokens.list).toHaveBeenCalled();
    });

    it('toasts an error when loading fails', () => {
        tokens.list.mockReturnValue(throwError(() => ({ status: 500 })));
        fixture.detectChanges();
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });

    it('sets loadFailed when the initial load errors', () => {
        tokens.list.mockReturnValue(throwError(() => ({ status: 500 })));
        fixture.detectChanges();
        expect(component.loadFailed).toBe(true);
    });

    it('clears loadFailed after a successful reload', () => {
        tokens.list.mockReturnValue(throwError(() => ({ status: 500 })));
        fixture.detectChanges();
        expect(component.loadFailed).toBe(true);

        tokens.list.mockReturnValue(of([token()]));
        component.load();

        expect(component.loadFailed).toBe(false);
    });

    it('shows the failure banner even when stale rows are still on screen', () => {
        fixture.detectChanges();
        component.personalTokens = [token()];
        component.loadFailed = true;
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="mcp-token-load-failed"]')).not.toBeNull();
    });

    it('drops a superseded response when an older in-flight request resolves last', () => {
        const first = new Subject<McpToken[]>();
        const second = new Subject<McpToken[]>();
        tokens.list.mockReturnValueOnce(first.asObservable()).mockReturnValueOnce(second.asObservable());

        fixture.detectChanges();
        component.load();

        second.next([token({ id: 'b1', name: 'second' })]);
        first.next([token({ id: 'a1', name: 'first' })]);

        expect(component.personalTokens).toEqual([token({ id: 'b1', name: 'second' })]);
    });

    it('holds loading while the listing is in flight', () => {
        const listed = new Subject<McpToken[]>();
        tokens.list.mockReturnValue(listed.asObservable());

        fixture.detectChanges();
        expect(component.loading).toBe(true);

        listed.next([token()]);
        listed.complete();
        expect(component.loading).toBe(false);
    });

    // PrimeNG returns null while a dialog of this type is still tearing down.
    it('survives open() returning null', () => {
        fixture.detectChanges();
        dialogs.open.mockReturnValue(null as any);

        expect(() => component.openCreate()).not.toThrow();
        expect(() => fixture.destroy()).not.toThrow();
    });

});

describe('McpAccessComponent, signed out', () => {

    let fixture: ComponentFixture<McpAccessComponent>;
    let tokens: MockedObject<McpTokenService>;
    let auth: any;
    let analytics: MockedObject<AnalyticsService>;

    function el(testId: string): HTMLElement | null {
        return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    }

    beforeEach(async () => {
        tokens = spyObj<McpTokenService>('McpTokenService', ['list', 'create', 'revoke']);
        tokens.list.mockReturnValue(of([token()]));
        auth = {
            signedIn$: new BehaviorSubject<boolean>(false),
            isUserLoggedIn: () => of(false),
            sessionChanged: vi.fn(),
            login: vi.fn()
        };
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackSignInPromptShown', 'trackSignInPromptClicked']);

        const confirmations = spyObj<ConfirmationService>('ConfirmationService', ['confirm'], { requireConfirmation$: new Subject<any>().asObservable() });

        await TestBed.configureTestingModule({
            imports: [McpAccessComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: McpTokenService, useValue: tokens },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: AutomationApiService, useValue: automationApiStub },
                { provide: McpSettingsService, useValue: settings },
                { provide: McpTrustedRedirectService, useValue: { list: () => of([]) } },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: ConfirmationService, useValue: confirmations },
                { provide: AuthService, useValue: auth },
                { provide: AnalyticsService, useValue: analytics },
                { provide: S3BackendConnectionService, useValue: spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['getConnections']) }
            ]
        })
            .overrideComponent(McpAccessComponent, { set: { providers: [
                    { provide: DialogService, useValue: spyObj<DialogService>('DialogService', ['open']) },
                    { provide: ConfirmationService, useValue: confirmations },
                    { provide: FolderOpener, useValue: spyObj<FolderOpener>('FolderOpener', ['open']) }
                ] } })
            .compileComponents();

        fixture = TestBed.createComponent(McpAccessComponent);
        fixture.detectChanges();
    });

    it('asks the backend for nothing', () => {
        expect(tokens.list).not.toHaveBeenCalled();
    });

    it('explains what an account would buy them, instead of a token list', () => {
        expect(el('mcp-signed-out')).toBeTruthy();
        expect(el('mcp-new-token')).toBeFalsy();
        expect(el('mcp-audit-settings')).toBeFalsy();
    });

    it('comes back here after signing in, rather than dumping them on the connections list', () => {
        el('mcp-sign-in')!.click();

        expect(auth.login).toHaveBeenCalledWith('/mcp', 'mcp');
    });

    it('records the click as the mcp prompt', () => {
        el('mcp-sign-in')!.click();

        expect(analytics.trackSignInPromptClicked).toHaveBeenCalledWith('mcp');
    });

    it('reports the mcp prompt shown once, on arrival while signed out', () => {
        expect(analytics.trackSignInPromptShown).toHaveBeenCalledTimes(1);
        expect(analytics.trackSignInPromptShown).toHaveBeenCalledWith('mcp');
    });

    it('loads the tokens once they sign in, without a reload', () => {
        auth.signedIn$.next(true);
        fixture.detectChanges();

        expect(tokens.list).toHaveBeenCalled();
        expect(el('mcp-signed-out')).toBeFalsy();
        expect(el('mcp-audit-settings')).toBeTruthy();
    });

    it('reports the prompt again if it returns after a sign-out', () => {
        auth.signedIn$.next(true);
        analytics.trackSignInPromptShown.mockClear();

        auth.signedIn$.next(false);

        expect(analytics.trackSignInPromptShown).toHaveBeenCalledTimes(1);

        expect(analytics.trackSignInPromptShown).toHaveBeenCalledWith('mcp');
    });

    it('checks before telling a user they have no account, and repairs what the tab believed', async () => {
        // A tab that probed signed-out once keeps replaying it: nothing polls, and signing in
        // from another tab never reaches this one. Believing it offers a Sign in button that
        // leads back here, signed in, offering it again.
        auth.isUserLoggedIn = () => of(true);
        auth.sessionChanged.mockImplementation(() => auth.signedIn$.next(true));

        fixture = TestBed.createComponent(McpAccessComponent);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(auth.sessionChanged).toHaveBeenCalledWith(true);
        expect(el('mcp-signed-out')).toBeFalsy();
    });
});

describe('McpAccessComponent and log agents', () => {

    async function render(enabled: boolean): Promise<ComponentFixture<McpAccessComponent>> {
        const tokens = spyObj<McpTokenService>('McpTokenService', ['list']);
        tokens.list.mockReturnValue(of([]));
        const agents = spyObj<LogAgentService>('LogAgentService', ['list']);
        agents.list.mockReturnValue(of([]));
        const confirmations = spyObj<ConfirmationService>('ConfirmationService', ['confirm'], { requireConfirmation$: new Subject<any>().asObservable() });
        await TestBed.configureTestingModule({
            imports: [McpAccessComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: McpTokenService, useValue: tokens },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: AutomationApiService, useValue: automationApiStub },
                { provide: McpSettingsService, useValue: settings },
                { provide: McpTrustedRedirectService, useValue: { list: () => of([]) } },
                { provide: LogAgentService, useValue: agents },
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => enabled && flag === 'LOG_AGENTS' } },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: AuthService, useValue: {
                        signedIn$: new BehaviorSubject<boolean>(true), isUserLoggedIn: () => of(true),
                        sessionChanged: vi.fn()
                    } },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSignInPromptShown']) },
                { provide: S3BackendConnectionService, useValue: { getConnections: () => of([]) } }
            ]
        })
            .overrideComponent(McpAccessComponent, { set: { providers: [
                    { provide: DialogService, useValue: spyObj<DialogService>('DialogService', ['open']) },
                    { provide: ConfirmationService, useValue: confirmations },
                    { provide: FolderOpener, useValue: spyObj<FolderOpener>('FolderOpener', ['open']) }
                ] } })
            .overrideComponent(LogAgentsComponent, { set: { providers: [
                    { provide: DialogService, useValue: spyObj<DialogService>('DialogService', ['open']) },
                    { provide: ConfirmationService, useValue: confirmations },
                    { provide: LogAgentOpener, useValue: spyObj<LogAgentOpener>('LogAgentOpener', ['open']) }
                ] } })
            .compileComponents();
        const fixture = TestBed.createComponent(McpAccessComponent);
        fixture.detectChanges();
        return fixture;
    }

    // They have a page of their own (/log-agents), behind their own server switch.
    it('are not on the MCP page, even with LOG_AGENTS on', async () => {
        const fixture = await render(true);
        expect(fixture.nativeElement.querySelector('[data-testid="log-agents"]')).toBeNull();
    });
});

describe('McpAccessComponent with automations', () => {
    let fixture: ComponentFixture<McpAccessComponent>;
    let tokens: MockedObject<McpTokenService>;
    let confirmations: MockedObject<ConfirmationService>;
    let automationApi: {
        list: Mock;
    };

    const agent = token({ id: 'agent', name: 'Claude', scope: 'WRITE', automations: 'MANAGE', purpose: 'AGENT' });
    const app = token({ id: 'app', name: 'n8n home', automations: 'MANAGE', purpose: 'AUTOMATION' });
    const reader = token({ id: 'reader', name: 'Cursor' });
    const madeByAgent = { id: 'w1', name: 'Contracts to CRM', createdBy: { type: 'token', name: 'Claude', tokenId: 'agent' } };

    beforeEach(async () => {
        tokens = spyObj<McpTokenService>('McpTokenService', ['list', 'create', 'revoke']);
        tokens.list.mockReturnValue(of([agent, app, reader]));
        tokens.revoke.mockReturnValue(of(undefined));
        confirmations = spyObj<ConfirmationService>('ConfirmationService', ['confirm'], { requireConfirmation$: new Subject<any>().asObservable() });
        automationApi = {
            list: vi.fn().mockReturnValue(of({
                items: [madeByAgent], counts: { all: 1, attention: 0, inactive: 0 }, page: 0, size: 100, total: 1
            })),
        };
        await TestBed.configureTestingModule({
            imports: [McpAccessComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: McpTokenService, useValue: tokens },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: AutomationApiService, useValue: automationApi },
                { provide: McpSettingsService, useValue: settings },
                { provide: McpTrustedRedirectService, useValue: { list: () => of([]) } },
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => flag === 'AUTOMATIONS' } },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: AuthService, useValue: {
                        signedIn$: new BehaviorSubject<boolean>(true), isUserLoggedIn: () => of(true),
                        sessionChanged: vi.fn()
                    } },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSignInPromptShown']) },
                { provide: S3BackendConnectionService, useValue: spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['getConnections']) }
            ]
        })
            .overrideComponent(McpAccessComponent, { set: { providers: [
                    { provide: DialogService, useValue: spyObj<DialogService>('DialogService', ['open']) },
                    { provide: ConfirmationService, useValue: confirmations },
                    { provide: FolderOpener, useValue: spyObj<FolderOpener>('FolderOpener', ['open']) }
                ] } })
            .compileComponents();
        fixture = TestBed.createComponent(McpAccessComponent);
        fixture.detectChanges();
    });

    it("lists agent tokens only: an app's token is under App access on Automations", () => {
        expect(fixture.componentInstance.personalTokens.map(t => t.id)).toEqual(['agent', 'reader']);
        const pointer = fixture.nativeElement.querySelector('[data-testid="mcp-app-access-pointer"]');
        expect(pointer?.textContent).toContain('under App access');
    });

    it('shows Manage automations and how many an agent set up', () => {
        const lines = Array.from(fixture.nativeElement.querySelectorAll('[data-testid="mcp-token-automations"]'))
            .map((el: any) => el.textContent.replace(/\s+/g, ' ').trim());
        expect(lines.length).toBe(1);
        expect(lines[0]).toContain('Manage automations');
        expect(lines[0]).toContain('Set up 1 automation');
        expect(lines[0]).toContain('See it on Automations');
    });

    it('warns that revoking deletes the automations the agent set up', () => {
        confirmations.confirm.mockImplementation((options: any) => { options.accept(); return confirmations; });
        fixture.componentInstance.confirmRevoke('agent');
        const options = vi.mocked(confirmations.confirm).mock.lastCall[0];
        expect(options.message).toContain('Contracts to CRM');
        expect(options.acceptLabel).toBe('Revoke and delete 1 automation');
        expect(tokens.revoke).toHaveBeenCalledWith('agent');
    });

    it('keeps the plain warning for a token that set up nothing', () => {
        fixture.componentInstance.confirmRevoke('reader');
        expect(vi.mocked(confirmations.confirm).mock.lastCall[0].acceptLabel).toBe('Revoke');
    });
});
