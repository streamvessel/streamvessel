import type { Mock, MockedObject } from 'vitest';
import { DatePipe } from '@angular/common';
import { DebugElement } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, NavigationExtras, Router, convertToParamMap } from '@angular/router';
import { By } from '@angular/platform-browser';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';
import { Confirmation, ConfirmationService } from 'primeng/api';
import { DynamicDialogRef } from 'primeng/dynamicdialog';
import { SharingComponent } from './sharing.component';
import { ManageAccessDialogService } from '../manage-access/manage-access-dialog.service';
import { ConnectionShareService } from '../../connectors/s3/backend/connection-share.service';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { ConnectionShare } from '../../service/dto/connection-share';
import { S3Connection } from '../../service/dto/S3Connection';
import { AuthService } from '../../../../service/auth.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { environment } from '../../../../../environments/environment';
import { spyObj } from '../../../../../testing/spy-obj';
import { McpTokenService } from '../../../common/service/mcp/mcp-token.service';
import { McpTokenOnMyConnection, McpTokenPlacesService } from '../../../common/service/mcp/mcp-token-places.service';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { McpToken } from '../../../common/service/dto/McpToken';

const share = (over: Partial<ConnectionShare> = {}): ConnectionShare => ({
    shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io', bucket: 'media',
    keyPrefix: 'reports/', permission: 'WRITE', createdAt: '2026-08-26T10:00:00Z',
    notifiedAt: null, notifyStatus: 'PENDING', acceptedAt: null, ...over,
});

const connection = (over: Partial<S3Connection> = {}): S3Connection => ({
    connectionId: 'c1', connectionName: 'Acme production', accessKey: 'AK', secretKey: 'SK',
    serviceEndpoint: 'https://s3.amazonaws.com', ...over,
});

const SHARES = [
    share(),
    share({ shareId: 's2', recipientEmail: 'ann@acme.io' }),
    share({ shareId: 's3', connectionId: 'c2', recipientEmail: 'dave@acme.io' }),
];

const CONNECTIONS = [
    connection(),
    connection({ connectionId: 'c2', connectionName: 'Beta staging' }),
];

describe('SharingComponent', () => {

    let fixture: ComponentFixture<SharingComponent>;
    let component: SharingComponent;
    let shares: MockedObject<ConnectionShareService>;
    let connections: MockedObject<DynamicS3ConnectionService>;
    let dialog: MockedObject<ManageAccessDialogService>;
    let confirmation: MockedObject<ConfirmationService>;
    let router: MockedObject<Router>;
    let queryParams: Record<string, string>;
    let signedIn$: BehaviorSubject<boolean>;
    let auth: {
        signedIn$: BehaviorSubject<boolean>;
        login: Mock;
    };
    let analytics: MockedObject<AnalyticsService>;
    let mcpTokens: MockedObject<McpTokenService>;
    let tokenPlaces: MockedObject<McpTokenPlacesService>;
    let mcpShown: boolean;

    const query = (testid: string): HTMLElement => fixture.nativeElement.querySelector(`[data-testid="${testid}"]`);
    const all = (testid: string): HTMLElement[] => Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${testid}"]`));
    const connectionCells = (): HTMLElement[] => all('share-row-connection');
    const headers = (): string[] => Array.from(fixture.nativeElement.querySelectorAll('th') as NodeListOf<HTMLElement>)
        .map(th => th.textContent.trim());
    const levels = (): DebugElement[] => fixture.debugElement.queryAll(By.css('[data-testid="share-row-permission"]'));
    const confirmArgs = (): Confirmation => vi.mocked(confirmation.confirm).mock.lastCall[0];
    const filterInput = (): HTMLInputElement => fixture.nativeElement.querySelector('#sharing-filter');
    const type = (text: string): void => {
        const input = filterInput();
        input.value = text;
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
    };
    const pickConnection = (connectionId: string): void => {
        fixture.debugElement.query(By.css('[data-testid="sharing-connection-filter"]'))
            .triggerEventHandler('onChange', { value: connectionId });
        fixture.detectChanges();
    };
    const people = (): HTMLElement[] => all('share-row-person');
    const recipients = (): string[] => people().map(button => button.textContent.trim());
    const box = (host: Element): HTMLElement => host.querySelector('.p-checkbox-input');
    const tickRow = (index: number): void => {
        box(all('share-row-select')[index]).click();
        fixture.detectChanges();
    };
    const ticked = (): boolean[] => Array.from(fixture.nativeElement.querySelectorAll('[data-testid="share-row-select"] input[type="checkbox"]') as NodeListOf<HTMLInputElement>)
        .map(input => input.checked);
    const selectedIds = (): string[] => component.selection.map(row => row.shareId);
    /** Opens the page as a link with these query params would. */
    const openWith = (params: Record<string, string>): void => {
        queryParams = params;
        fixture.detectChanges();
    };
    const lastNavigation = (): NavigationExtras => vi.mocked(router.navigate).mock.lastCall[1];
    const bulkRevoke = (): void => {
        query('sharing-bulk-revoke').click();
        fixture.detectChanges();
    };

    beforeEach(async () => {
        shares = spyObj<ConnectionShareService>('ConnectionShareService', ['list', 'updatePermission', 'revoke', 'notify']);
        connections = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['getConnections']);
        dialog = spyObj<ManageAccessDialogService>('ManageAccessDialogService', ['open']);
        // ConfirmDialog's constructor subscribes to requireConfirmation$
        // (primeng-confirmdialog.mjs:301), so a bare confirm-only spy throws on first
        // detectChanges(). The component provides its own ConfirmationService, so this has to
        // go in via overrideComponent — a TestBed provider would be shadowed.
        confirmation = spyObj<ConfirmationService>('ConfirmationService', ['confirm'], { requireConfirmation$: new Subject() });
        router = spyObj<Router>('Router', ['navigate']);
        router.navigate.mockReturnValue(Promise.resolve(true));
        queryParams = {};
        signedIn$ = new BehaviorSubject<boolean>(true);
        auth = { signedIn$, login: vi.fn() };
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackSignInPromptShown', 'trackSignInPromptClicked']);

        shares.list.mockReturnValue(of(SHARES));
        shares.updatePermission.mockReturnValue(of(share()));
        shares.revoke.mockReturnValue(of(void 0));
        shares.notify.mockReturnValue(of(void 0));
        connections.getConnections.mockReturnValue(of(CONNECTIONS));
        mcpTokens = spyObj<McpTokenService>('McpTokenService', ['list', 'revoke']);
        mcpTokens.list.mockReturnValue(of([]));
        mcpTokens.revoke.mockReturnValue(of(void 0));
        tokenPlaces = spyObj<McpTokenPlacesService>('McpTokenPlacesService', ['onMyConnections']);
        tokenPlaces.onMyConnections.mockReturnValue(of([]));
        // Off unless a spec turns it on: the people half of the page does not depend on MCP.
        mcpShown = false;

        await TestBed.configureTestingModule({
            imports: [SharingComponent, NoopAnimationsModule],
            providers: [
                { provide: ConnectionShareService, useValue: shares },
                { provide: DynamicS3ConnectionService, useValue: connections },
                { provide: ManageAccessDialogService, useValue: dialog },
                { provide: Router, useValue: router },
                { provide: AuthService, useValue: auth },
                { provide: AnalyticsService, useValue: analytics },
                { provide: McpTokenService, useValue: mcpTokens },
                { provide: McpTokenPlacesService, useValue: tokenPlaces },
                { provide: ServerFeatures, useValue: { shown: (feature: string) => feature === 'mcp' && mcpShown } },
                // Read lazily, so a spec can set the query params after the TestBed is built.
                {
                    provide: ActivatedRoute,
                    useValue: {
                        snapshot: {
                            get queryParamMap() { return convertToParamMap(queryParams); }
                        }
                    }
                },
            ],
        })
            .overrideComponent(SharingComponent, { set: { providers: [{ provide: ConfirmationService, useValue: confirmation }] } })
            .compileComponents();

        fixture = TestBed.createComponent(SharingComponent);
        component = fixture.componentInstance;
    });

    // The extension lets a signed-out visitor in; the page is the invitation to sign in.
    describe('on a target with no login guard', () => {
        let originalTarget: string;

        beforeEach(() => {
            originalTarget = environment.target;
            (environment as any).target = 'extension';
        });
        afterEach(() => (environment as any).target = originalTarget);

        it('asks a signed-out user to sign in or create an account, and asks nothing of the account', () => {
            signedIn$.next(false);
            fixture.detectChanges();

            expect(query('sharing-signed-out')).toBeTruthy();
            expect(query('sharing-sign-in').textContent).toContain('Sign in or create an account');
            expect(query('sharing-heading')).toBeNull();
            expect(shares.list).not.toHaveBeenCalled();
            expect(analytics.trackSignInPromptShown).toHaveBeenCalledTimes(1);
            expect(analytics.trackSignInPromptShown).toHaveBeenCalledWith('sharing');
        });

        it('sends the sign-in button to login, attributed to this page', () => {
            signedIn$.next(false);
            fixture.detectChanges();

            query('sharing-sign-in').click();

            expect(analytics.trackSignInPromptClicked).toHaveBeenCalledWith('sharing');
            expect(auth.login).toHaveBeenCalledWith(router.url, 'sharing');
        });

        it('lists the grants once signed in', () => {
            signedIn$.next(false);
            fixture.detectChanges();

            signedIn$.next(true);
            fixture.detectChanges();

            expect(query('sharing-signed-out')).toBeNull();
            expect(all('share-row').length).toBe(3);
        });

        it('drops the list on signing out, and an answer that lands afterwards', () => {
            const slow = new Subject<ReturnType<typeof share>[]>();
            shares.list.mockReturnValue(slow);
            fixture.detectChanges();

            signedIn$.next(false);
            slow.next(SHARES);
            slow.complete();
            fixture.detectChanges();

            expect(component.rows).toEqual([]);
            expect(query('sharing-signed-out')).toBeTruthy();
        });

        it('draws nothing until it knows whether anyone is signed in', () => {
            auth.signedIn$ = new Subject<boolean>() as unknown as BehaviorSubject<boolean>;
            fixture.detectChanges();

            expect(query('sharing-signed-out')).toBeNull();
            expect(query('sharing-heading')).toBeNull();
            expect(shares.list).not.toHaveBeenCalled();
        });
    });

    // Behind the web shell's login guard, which has already answered.
    it('never asks the web to sign in', () => {
        signedIn$.next(false);
        fixture.detectChanges();

        expect(query('sharing-signed-out')).toBeNull();
        expect(shares.list).toHaveBeenCalled();
        expect(analytics.trackSignInPromptShown).not.toHaveBeenCalled();
    });

    it('lists every grant, naming the connection it belongs to', () => {
        fixture.detectChanges();

        expect(all('share-row').length).toBe(3);
        expect(connectionCells().map(td => td.textContent.trim()))
            .toEqual(['Acme production', 'Acme production', 'Beta staging']);
        expect(all('share-row')[0].textContent).toContain('ann@acme.io');
    });

    it('asks for the grants the user made and only the connections they own', () => {
        fixture.detectChanges();

        expect(shares.list).toHaveBeenCalledWith();
        expect(connections.getConnections).toHaveBeenCalledWith();
    });

    it('leads with the connection and dims a repeat of it', () => {
        fixture.detectChanges();

        expect(headers()).toEqual(['', 'Connection', 'Recipient', 'Access', 'Granted', 'Revoke']);
        expect(connectionCells().map(td => td.classList.contains('share-connection-dim')))
            .toEqual([false, true, false]);
    });

    it('shows when each grant was made', () => {
        fixture.detectChanges();

        // The formatted date, not just the year: '2026' survives losing the pipe entirely.
        const granted = new DatePipe('en-US').transform(SHARES[0].createdAt, 'mediumDate')!;
        expect(all('share-row')[0].textContent.replace(/\s+/g, ' ')).toContain(granted);
    });

    it('shows a skeleton until both requests have answered', () => {
        const late = new Subject<S3Connection[]>();
        connections.getConnections.mockReturnValue(late);
        fixture.detectChanges();

        expect(query('sharing-loading')).toBeTruthy();
        expect(all('share-row').length).toBe(0);
        expect(query('sharing-empty-state')).toBeFalsy();

        late.next(CONNECTIONS);
        late.complete();
        fixture.detectChanges();

        expect(query('sharing-loading')).toBeFalsy();
        expect(all('share-row').length).toBe(3);
    });

    it('says what the page is for when nothing has been shared', () => {
        shares.list.mockReturnValue(of([]));
        fixture.detectChanges();

        expect(query('sharing-empty-state')).toBeTruthy();
        expect(all('share-row').length).toBe(0);
    });

    it('offers a retry when the grants cannot be loaded, and reruns the whole load', () => {
        shares.list.mockReturnValue(throwError(() => new Error('boom')));
        fixture.detectChanges();

        expect(query('sharing-load-failed')).toBeTruthy();
        expect(query('sharing-loading')).toBeFalsy();
        expect(query('sharing-empty-state')).toBeFalsy();

        shares.list.mockReturnValue(of(SHARES));
        query('sharing-retry').click();
        fixture.detectChanges();

        expect(connections.getConnections).toHaveBeenCalledTimes(2);
        expect(query('sharing-load-failed')).toBeFalsy();
        expect(all('share-row').length).toBe(3);
    });

    it('shows the error state when the connections cannot be loaded', () => {
        connections.getConnections.mockReturnValue(throwError(() => new Error('boom')));
        fixture.detectChanges();

        expect(query('sharing-load-failed')).toBeTruthy();
    });

    it('ignores a load the user has already retried past', () => {
        const stalled = new Subject<ConnectionShare[]>();
        shares.list.mockReturnValue(stalled);
        fixture.detectChanges();

        shares.list.mockReturnValue(of([share({ shareId: 's9', recipientEmail: 'zoe@acme.io' })]));
        component.load();
        fixture.detectChanges();
        expect(all('share-row').length).toBe(1);

        stalled.next(SHARES);
        stalled.complete();
        fixture.detectChanges();

        expect(all('share-row').length).toBe(1);
        expect(all('share-row')[0].textContent).toContain('zoe@acme.io');
    });

    it('reloads once the share dialog is closed', () => {
        const closed = new Subject<void>();
        dialog.open.mockReturnValue({ onClose: closed, close: () => { } } as unknown as DynamicDialogRef);
        fixture.detectChanges();

        query('sharing-share-connection').click();
        closed.next();

        expect(shares.list).toHaveBeenCalledTimes(2);
    });

    it('changes a row access level and shows what the server has afterwards', () => {
        fixture.detectChanges();

        shares.list.mockReturnValue(of([share({ shareId: 's2', recipientEmail: 'ann@acme.io', permission: 'FULL' })]));
        levels()[0].triggerEventHandler('onChange', { value: 'FULL' });
        fixture.detectChanges();

        expect(shares.updatePermission).toHaveBeenCalledWith('s2', 'FULL', undefined);
        expect(all('share-row').length).toBe(1);
        expect(all('share-row')[0].textContent).toContain('ann@acme.io');
    });

    it('asks before revoking, and revokes nothing until the confirmation is accepted', () => {
        fixture.detectChanges();

        all('share-row-revoke')[0].click();
        expect(confirmation.confirm).toHaveBeenCalled();
        // Without the element on the page nothing ever renders the prompt, so nothing can accept.
        expect(fixture.nativeElement.querySelector('p-confirmdialog')).toBeTruthy();
        expect(shares.revoke).not.toHaveBeenCalled();

        confirmArgs().accept();
        expect(shares.revoke).toHaveBeenCalledWith('s2');
    });

    it('names the recipient, the scope and the connection in the revoke confirmation', () => {
        fixture.detectChanges();

        all('share-row-revoke')[0].click();
        expect(confirmArgs().message).toBe('This revokes ann@acme.io\'s grant to s3://media/reports/ on “Acme production”. '
            + 'This cannot be undone.');
    });

    it('names the whole connection when the grant is not scoped to a bucket', () => {
        shares.list.mockReturnValue(of([share({ bucket: '', keyPrefix: '' })]));
        fixture.detectChanges();

        all('share-row-revoke')[0].click();
        expect(confirmArgs().message).toBe('This revokes bob@acme.io\'s grant to all of “Acme production”. This cannot be undone.');
    });

    it('asks the backend to send the invitation email again', () => {
        shares.list.mockReturnValue(of([share({ notifyStatus: 'FAILED' })]));
        fixture.detectChanges();

        query('share-row-resend').click();
        expect(shares.notify).toHaveBeenCalledWith('s1');
    });

    it('leaves a resend the daily email limit refused to the row, but reports any other 429', () => {
        shares.list.mockReturnValue(of([share({ notifyStatus: 'SENT' })]));
        fixture.detectChanges();

        shares.notify.mockReturnValue(throwError(() => ({ status: 429, error: { errorCode: 'InvitationResendsUsedUpToday' } })));
        query('share-row-resend').click();
        expect(component.actionFailed).toBe(false);

        shares.notify.mockReturnValue(throwError(() => ({ status: 429 })));
        fixture.detectChanges();
        query('share-row-resend').click();
        expect(component.actionFailed).toBe(true);
    });

    it('holds the row while its action is in flight, so it cannot be fired twice', () => {
        fixture.detectChanges();
        shares.updatePermission.mockReturnValue(new Subject<ConnectionShare>());

        levels()[0].triggerEventHandler('onChange', { value: 'FULL' });
        fixture.detectChanges();

        expect(all('share-row')[0].classList).toContain('share-row-busy');
        expect((all('share-row-revoke')[0] as HTMLButtonElement).disabled).toBe(true);
        expect(all('share-row')[1].classList).not.toContain('share-row-busy');
    });

    it('reports a row action that did not go through, and frees the row again', () => {
        fixture.detectChanges();
        shares.updatePermission.mockReturnValue(throwError(() => ({ status: 500 })));

        levels()[0].triggerEventHandler('onChange', { value: 'FULL' });
        fixture.detectChanges();

        expect(query('sharing-action-failed')).toBeTruthy();
        expect(all('share-row')[0].classList).not.toContain('share-row-busy');
        expect((all('share-row-revoke')[0] as HTMLButtonElement).disabled).toBe(false);
    });

    it('clears the failure report once a later action succeeds', () => {
        fixture.detectChanges();
        shares.updatePermission.mockReturnValue(throwError(() => ({ status: 500 })));
        levels()[0].triggerEventHandler('onChange', { value: 'FULL' });
        fixture.detectChanges();
        expect(query('sharing-action-failed')).toBeTruthy();

        shares.updatePermission.mockReturnValue(of(share()));
        levels()[0].triggerEventHandler('onChange', { value: 'READ' });
        fixture.detectChanges();

        expect(query('sharing-action-failed')).toBeFalsy();
    });

    it('refreshes after a row action without blanking the table', () => {
        fixture.detectChanges();
        const slow = new Subject<ConnectionShare[]>();
        shares.list.mockReturnValue(slow);

        levels()[0].triggerEventHandler('onChange', { value: 'FULL' });
        fixture.detectChanges();

        expect(query('sharing-loading')).toBeFalsy();
        expect(all('share-row').length).toBe(3);

        slow.next([share()]);
        slow.complete();
        fixture.detectChanges();

        expect(all('share-row').length).toBe(1);
    });

    it('lets a later refresh win over an earlier one still in flight', () => {
        fixture.detectChanges();
        const stalled = new Subject<ConnectionShare[]>();
        shares.list.mockReturnValue(stalled);
        levels()[0].triggerEventHandler('onChange', { value: 'FULL' });

        shares.list.mockReturnValue(of([share({ shareId: 's9', recipientEmail: 'zoe@acme.io' })]));
        levels()[1].triggerEventHandler('onChange', { value: 'READ' });
        fixture.detectChanges();
        expect(all('share-row').length).toBe(1);

        stalled.next(SHARES);
        stalled.complete();
        fixture.detectChanges();

        expect(all('share-row').length).toBe(1);
        expect(all('share-row')[0].textContent).toContain('zoe@acme.io');
    });

    it('narrows the table to the grants matching what is typed', () => {
        fixture.detectChanges();

        type('dave');
        expect(recipients()).toEqual(['dave@acme.io']);

        type('beta');
        expect(recipients()).toEqual(['dave@acme.io']);
    });

    it('counts the grants on show against every grant there is', () => {
        fixture.detectChanges();
        expect(query('sharing-count').textContent.trim()).toBe('3 grants');

        type('dave');
        expect(query('sharing-count').textContent.trim()).toBe('1 of 3 grants');

        type('acme');
        expect(query('sharing-count').textContent.trim()).toBe('3 grants');
    });

    it('narrows to one connection, keyed by its id and not by its name', () => {
        connections.getConnections.mockReturnValue(of([
            connection(),
            connection({ connectionId: 'c2', connectionName: 'Acme production' }),
        ]));
        fixture.detectChanges();

        pickConnection('c2');

        expect(recipients()).toEqual(['dave@acme.io']);
        expect(query('sharing-count').textContent.trim()).toBe('1 of 3 grants');
    });

    it('offers every connection that has a grant, behind an all-connections choice', () => {
        fixture.detectChanges();

        fixture.nativeElement.querySelector('[data-testid="sharing-connection-filter"]').click();
        fixture.detectChanges();

        expect(Array.from(document.querySelectorAll('.p-select-option')).map(li => li.textContent.trim()))
            .toEqual(['All connections', 'Acme production', 'Beta staging']);
    });

    it('undims a connection whose first row the filter took away', () => {
        fixture.detectChanges();
        expect(connectionCells().map(td => td.classList.contains('share-connection-dim')))
            .toEqual([false, true, false]);

        type('bob');

        expect(recipients()).toEqual(['bob@acme.io']);
        expect(connectionCells()[0].classList).not.toContain('share-connection-dim');
    });

    it('narrows to one person when their address is clicked, and says so in the filter', async () => {
        fixture.detectChanges();

        people()[0].click();
        fixture.detectChanges();

        expect(recipients()).toEqual(['ann@acme.io']);
        expect(query('sharing-count').textContent.trim()).toBe('1 of 3 grants');
        await fixture.whenStable();
        fixture.detectChanges();
        expect(filterInput().value).toBe('ann@acme.io');
    });

    it('drops the connection filter when a person is clicked, so none of theirs stays hidden', () => {
        shares.list.mockReturnValue(of([...SHARES,
            share({ shareId: 's4', connectionId: 'c2', recipientEmail: 'ann@acme.io' })]));
        fixture.detectChanges();
        pickConnection('c1');
        expect(recipients()).toEqual(['ann@acme.io', 'bob@acme.io']);

        people()[0].click();
        fixture.detectChanges();

        expect(recipients()).toEqual(['ann@acme.io', 'ann@acme.io']);
        expect(connectionCells().map(td => td.textContent.trim()))
            .toEqual(['Acme production', 'Beta staging']);
        expect(query('sharing-count').textContent.trim()).toBe('2 of 4 grants');
        expect(component.filterConnectionId).toBeNull();
    });

    it('says nothing matches rather than claiming nothing has been shared', () => {
        fixture.detectChanges();

        type('nobody');

        expect(query('sharing-no-matches')).toBeTruthy();
        expect(query('sharing-empty-state')).toBeFalsy();
        expect(all('share-row').length).toBe(0);
        expect(query('sharing-count').textContent.trim()).toBe('0 of 3 grants');
    });

    it('brings every grant back when the filter is cleared', async () => {
        fixture.detectChanges();
        pickConnection('c2');
        type('nobody');
        expect(query('sharing-no-matches')).toBeTruthy();

        query('sharing-clear-filter').click();
        fixture.detectChanges();
        // ngModel pushes the cleared value back to the input a microtask later.
        await fixture.whenStable();
        fixture.detectChanges();

        expect(all('share-row').length).toBe(3);
        expect(filterInput().value).toBe('');
        expect(query('sharing-count').textContent.trim()).toBe('3 grants');
    });

    it('offers nothing to filter when nothing has been shared', () => {
        shares.list.mockReturnValue(of([]));
        fixture.detectChanges();

        expect(query('sharing-toolbar')).toBeFalsy();
        expect(query('sharing-empty-state')).toBeTruthy();
    });

    it('offers no bulk action until something is selected', () => {
        fixture.detectChanges();

        expect(query('sharing-bulk-bar')).toBeFalsy();
        expect(ticked()).toEqual([false, false, false]);
    });

    it('names how many grants the bulk revoke would remove', () => {
        fixture.detectChanges();

        tickRow(0);
        expect(query('sharing-bulk-revoke').textContent).toContain('Revoke 1 grant');

        tickRow(1);
        expect(query('sharing-bulk-revoke').textContent).toContain('Revoke 2 grants');
        expect(query('sharing-bulk-count').textContent).toContain('2 grants selected');
    });

    it('revokes every selected grant once, and nothing before the confirmation is accepted', () => {
        fixture.detectChanges();
        tickRow(0);
        tickRow(1);

        bulkRevoke();
        expect(confirmation.confirm).toHaveBeenCalled();
        expect(shares.revoke).not.toHaveBeenCalled();

        confirmArgs().accept();
        expect(vi.mocked(shares.revoke).mock.calls).toEqual([['s2'], ['s1']]);
    });

    it('names every person and connection the bulk revoke reaches', () => {
        shares.list.mockReturnValue(of([
            share({ shareId: 's1', bucket: '', keyPrefix: '' }),
            share({ shareId: 's3', connectionId: 'c2', bucket: '', keyPrefix: '' }),
        ]));
        fixture.detectChanges();
        tickRow(0);
        tickRow(1);

        bulkRevoke();

        expect(confirmArgs().message).toBe('This revokes 2 grants — bob@acme.io: all of “Acme production” and '
            + 'all of “Beta staging”. This cannot be undone.');
    });

    it('names the exact scope of every grant, not just the connection it is on', () => {
        shares.list.mockReturnValue(of([
            share({ shareId: 's1' }),
            share({ shareId: 's2', bucket: 'logs', keyPrefix: '' }),
        ]));
        fixture.detectChanges();
        tickRow(0);
        tickRow(1);

        bulkRevoke();

        expect(confirmArgs().message).toBe('This revokes 2 grants — bob@acme.io: s3://media/reports/ on “Acme production” '
            + 'and s3://logs on “Acme production”. This cannot be undone.');
    });

    it('counts people and connections rather than spelling out a large selection', () => {
        const many = Array.from({ length: 40 }, (_, i) => share({
            shareId: 's' + i,
            connectionId: i < 20 ? 'c1' : 'c2',
            recipientEmail: 'p' + String(i % 12).padStart(2, '0') + '@acme.io',
        }));
        shares.list.mockReturnValue(of(many));
        fixture.detectChanges();
        box(query('share-select-all')).click();
        fixture.detectChanges();
        expect(selectedIds().length).toBe(40);

        bulkRevoke();

        expect(confirmArgs().message).toBe('This revokes 40 grants — p00@acme.io, p01@acme.io, p02@acme.io and 9 other people, '
            + 'across 2 connections. This cannot be undone.');
    });

    it('says which grants survived a partial failure, and shows what the server has after', () => {
        fixture.detectChanges();
        tickRow(0);
        tickRow(1);
        shares.revoke.mockImplementation((shareId: string) => shareId === 's1' ? throwError(() => ({ status: 500 })) : of(void 0));
        shares.list.mockReturnValue(of([SHARES[0], SHARES[2]]));

        bulkRevoke();
        confirmArgs().accept();
        fixture.detectChanges();

        expect(vi.mocked(shares.revoke).mock.calls).toEqual([['s2'], ['s1']]);
        expect(query('sharing-bulk-failed').textContent.trim()).toBe('1 grant could not be revoked — bob@acme.io: s3://media/reports/ on '
            + '“Acme production”. Nothing changed.');
        expect(all('share-row').length).toBe(2);
        expect(selectedIds()).toEqual([]);
    });

    it('counts a grant the server no longer has as revoked, not as one that survived', () => {
        fixture.detectChanges();
        tickRow(0);
        tickRow(1);
        // Someone else revoked s1 in between; it is gone, which is what was asked for.
        shares.revoke.mockImplementation((shareId: string) => shareId === 's1' ? throwError(() => ({ status: 404 })) : of(void 0));
        shares.list.mockReturnValue(of([SHARES[0]]));

        bulkRevoke();
        confirmArgs().accept();
        fixture.detectChanges();

        expect(query('sharing-bulk-failed')).toBeFalsy();
    });

    it('says nothing went wrong when every revoke in the batch succeeded', () => {
        fixture.detectChanges();
        tickRow(0);
        tickRow(1);
        shares.list.mockReturnValue(of([SHARES[2]]));

        bulkRevoke();
        confirmArgs().accept();
        fixture.detectChanges();

        expect(query('sharing-bulk-failed')).toBeFalsy();
        expect(query('sharing-bulk-bar')).toBeFalsy();
        expect(all('share-row').length).toBe(1);
    });

    it('waits for every revoke before reporting, and refreshes once', () => {
        fixture.detectChanges();
        tickRow(0);
        tickRow(1);
        const slow = new Subject<void>();
        shares.revoke.mockImplementation((shareId: string) => shareId === 's1' ? slow : of(void 0));

        bulkRevoke();
        confirmArgs().accept();
        fixture.detectChanges();
        expect(shares.list).toHaveBeenCalledTimes(1);
        expect(all('share-row')[0].classList).toContain('share-row-busy');

        slow.next();
        slow.complete();
        fixture.detectChanges();

        expect(shares.list).toHaveBeenCalledTimes(2);
        expect(all('share-row')[0].classList).not.toContain('share-row-busy');
    });

    it('keeps a selected grant selected through a refresh that replaces every row', async () => {
        fixture.detectChanges();
        await fixture.whenStable();
        tickRow(0);
        expect(selectedIds()).toEqual(['s2']);

        // The same grants as new objects, one of them changed, which is what a refresh hands back.
        shares.list.mockReturnValue(of([
            share({ shareId: 's2', recipientEmail: 'ann@acme.io', permission: 'FULL' }),
            share(),
            share({ shareId: 's3', connectionId: 'c2', recipientEmail: 'dave@acme.io' }),
        ]));
        component.load();
        fixture.detectChanges();
        // ngModel hands a checkbox its value a microtask after the binding changes.
        await fixture.whenStable();
        fixture.detectChanges();

        expect(selectedIds()).toEqual(['s2']);
        expect(ticked()).toEqual([true, false, false]);
    });

    it('drops a selected grant that a refresh took away', () => {
        fixture.detectChanges();
        tickRow(0);
        tickRow(1);
        expect(selectedIds()).toEqual(['s2', 's1']);

        shares.list.mockReturnValue(of([SHARES[0], SHARES[2]]));
        component.load();
        fixture.detectChanges();

        expect(selectedIds()).toEqual(['s1']);
        expect(query('sharing-bulk-revoke').textContent).toContain('Revoke 1 grant');
    });

    it('drops the selection when the filter changes, so nothing hidden can be revoked', () => {
        fixture.detectChanges();
        tickRow(0);
        expect(selectedIds()).toEqual(['s2']);

        type('dave');
        expect(selectedIds()).toEqual([]);
        expect(query('sharing-bulk-bar')).toBeFalsy();

        tickRow(0);
        pickConnection('c2');
        expect(selectedIds()).toEqual([]);
    });

    it('drops the selection when one person is picked out, and when the filter is cleared', () => {
        fixture.detectChanges();
        tickRow(2);
        people()[0].click();
        fixture.detectChanges();
        expect(selectedIds()).toEqual([]);

        tickRow(0);
        component.clearFilter();
        fixture.detectChanges();
        expect(selectedIds()).toEqual([]);
    });

    it('lets the selection go without revoking anything', () => {
        fixture.detectChanges();
        tickRow(0);

        query('sharing-bulk-clear').click();
        fixture.detectChanges();

        expect(selectedIds()).toEqual([]);
        expect(query('sharing-bulk-bar')).toBeFalsy();
        expect(shares.revoke).not.toHaveBeenCalled();
    });

    it('drops a connection filter once that connection has no grants left', () => {
        fixture.detectChanges();
        pickConnection('c2');
        expect(all('share-row').length).toBe(1);

        shares.list.mockReturnValue(of([SHARES[0], SHARES[1]]));
        component.load();
        fixture.detectChanges();

        expect(all('share-row').length).toBe(2);
        expect(query('sharing-count').textContent.trim()).toBe('2 grants');
    });

    it('opens filtered to the person the link names', () => {
        openWith({ email: 'dave@acme.io' });

        expect(recipients()).toEqual(['dave@acme.io']);
        expect(query('sharing-count').textContent.trim()).toBe('1 of 3 grants');
    });

    it('matches a linked address whatever its case, as anything typed is matched', () => {
        openWith({ email: 'DAVE@Acme.IO' });

        expect(recipients()).toEqual(['dave@acme.io']);
    });

    it('opens filtered to the connection the link names', () => {
        openWith({ connection: 'c1' });

        expect(recipients()).toEqual(['ann@acme.io', 'bob@acme.io']);
        expect(component.filterConnectionId).toBe('c1');
        expect(query('sharing-count').textContent.trim()).toBe('2 of 3 grants');
    });

    // Both halves have to bite: this person holds a grant on each connection, and the named
    // connection has a grant to someone else.
    it('applies both halves of the link together', () => {
        shares.list.mockReturnValue(of([...SHARES,
            share({ shareId: 's4', connectionId: 'c2', recipientEmail: 'ann@acme.io' })]));

        openWith({ email: 'ann', connection: 'c1' });

        expect(recipients()).toEqual(['ann@acme.io']);
        expect(connectionCells().map(td => td.textContent.trim())).toEqual(['Acme production']);
        expect(query('sharing-count').textContent.trim()).toBe('1 of 4 grants');
    });

    it('shows every grant when the link carries no filter', () => {
        openWith({});

        expect(all('share-row').length).toBe(3);
        expect(component.filterText).toBe('');
        expect(component.filterConnectionId).toBeNull();
        expect(query('sharing-count').textContent.trim()).toBe('3 grants');
    });

    it('shows nothing, and says why, when the linked connection has no grants on it', () => {
        openWith({ connection: 'gone' });

        expect(all('share-row').length).toBe(0);
        expect(component.filterConnectionId).toBe('gone');
        expect(query('sharing-unknown-connection').textContent).toContain('gone');
        expect(query('sharing-no-matches')).toBeTruthy();
        expect(query('sharing-count').textContent.trim()).toBe('0 of 3 grants');
    });

    it('lets the reader out of a linked connection that matched nothing', () => {
        openWith({ connection: 'gone' });

        query('sharing-clear-filter').click();
        fixture.detectChanges();

        expect(all('share-row').length).toBe(3);
        expect(query('sharing-unknown-connection')).toBeFalsy();
    });

    it('keeps the linked connection filter through the load that brings the rows', () => {
        const late = new Subject<S3Connection[]>();
        connections.getConnections.mockReturnValue(late);
        openWith({ connection: 'c2' });
        expect(query('sharing-loading')).toBeTruthy();

        late.next(CONNECTIONS);
        late.complete();
        fixture.detectChanges();

        expect(component.filterConnectionId).toBe('c2');
        expect(recipients()).toEqual(['dave@acme.io']);
        expect(query('sharing-unknown-connection')).toBeFalsy();
    });

    it('treats a connection picked from the dropdown as picked, not as the one the link named', () => {
        openWith({ connection: 'gone' });
        expect(query('sharing-unknown-connection')).toBeTruthy();

        component.setFilterConnection('c2');
        fixture.detectChanges();
        expect(query('sharing-unknown-connection')).toBeFalsy();

        // c2's last grant goes; the auto-clear must still fire for a connection the user chose.
        shares.list.mockReturnValue(of([SHARES[0], SHARES[1]]));
        component.load();
        fixture.detectChanges();

        expect(component.filterConnectionId).toBeNull();
        expect(query('sharing-unknown-connection')).toBeFalsy();
    });

    it('takes a vanished connection out of the address bar, not just off the table', () => {
        openWith({ connection: 'c2' });
        router.navigate.mockClear();

        shares.list.mockReturnValue(of([SHARES[0], SHARES[1]]));
        component.load();
        fixture.detectChanges();

        expect(component.filterConnectionId).toBeNull();
        expect(lastNavigation().queryParams!['connection']).toBeNull();
    });

    it('still drops a linked connection once its last grant is revoked', () => {
        openWith({ connection: 'c2' });
        expect(all('share-row').length).toBe(1);

        shares.list.mockReturnValue(of([SHARES[0], SHARES[1]]));
        component.load();
        fixture.detectChanges();

        expect(component.filterConnectionId).toBeNull();
        expect(all('share-row').length).toBe(2);
        expect(query('sharing-unknown-connection')).toBeFalsy();
    });

    it('shows nothing selected when a link arrives filtered', () => {
        openWith({ email: 'dave@acme.io' });

        expect(selectedIds()).toEqual([]);
        expect(query('sharing-bulk-bar')).toBeFalsy();
    });

    it('opens the page without navigating', () => {
        openWith({ email: 'dave@acme.io' });

        expect(router.navigate).not.toHaveBeenCalled();
    });

    it('puts what is typed in the address bar, one entry rather than one per keystroke', () => {
        openWith({});

        type('dav');
        type('dave');

        expect(vi.mocked(router.navigate).mock.calls.map(args => args[1].replaceUrl)).toEqual([true, true]);
        expect(lastNavigation().queryParams).toEqual({ email: 'dave', connection: null, type: null });
    });

    it('puts the chosen connection in the address bar', () => {
        openWith({});

        pickConnection('c2');

        expect(lastNavigation().queryParams).toEqual({ email: null, connection: 'c2', type: null });
        expect(lastNavigation().replaceUrl).toBe(true);
    });

    it('takes the filter out of the address bar when it is cleared', () => {
        openWith({ email: 'dave@acme.io', connection: 'c2' });

        component.clearFilter();
        fixture.detectChanges();

        expect(lastNavigation().queryParams).toEqual({ email: null, connection: null, type: null });
        expect(lastNavigation().replaceUrl).toBe(true);
    });

    it('names the person in the address bar when their address is clicked', () => {
        openWith({ connection: 'c1' });

        people()[0].click();
        fixture.detectChanges();

        expect(lastNavigation().queryParams).toEqual({ email: 'ann@acme.io', connection: null, type: null });
    });

    describe('AI apps', () => {

        const key = (over: Partial<McpToken> = {}): McpToken => ({
            id: 'k1', name: 'Claude Code', tokenPrefix: 'svmcp_x', scope: 'READ', filePermissions: ['LIST', 'OPEN'],
            createdAt: '2026-08-01T00:00:00Z', lastUsedAt: null, expiresAt: null, revokedAt: null,
            scopes: [{ connectionId: 'c1', bucket: 'media', keyPrefix: 'invoices/' }], ...over,
        });
        const theirs = (over: Partial<McpTokenOnMyConnection> = {}): McpTokenOnMyConnection => ({
            tokenId: 't9', holderEmail: 'sam@acme.io', name: 'Cursor', kind: 'PERSONAL', filePermissions: ['LIST'],
            expiresAt: null, lastUsedAt: null, scopes: [{ connectionId: 'c2', bucket: 'logs' }], ...over,
        });
        const aiNames = (): string[] => all('sharing-ai-row-name').map(cell => cell.textContent.trim());
        const pickType = (type: string): void => {
            component.setFilterType(type as any);
            fixture.detectChanges();
        };

        beforeEach(() => {
            mcpShown = true;
            mcpTokens.list.mockReturnValue(of([
                key(),
                key({ id: 'k2', name: 'Everything', scopes: [] }),
                key({ id: 'k3', name: 'Old', revokedAt: '2026-08-02T00:00:00Z' }),
                key({ id: 'k4', name: 'ChatGPT', kind: 'OAUTH', tokenPrefix: null,
                    scopes: [{ connectionId: 'c1', bucket: 'media' }, { connectionId: 'c2', bucket: 'logs' }] }),
                key({ id: 'k5', name: 'n8n', purpose: 'AUTOMATION' }),
                key({ id: 'k6', name: 'Elsewhere', scopes: [{ connectionId: 'shared-with-me', bucket: 'x' }] }),
            ]));
            tokenPlaces.onMyConnections.mockReturnValue(of([theirs()]));
        });

        it('lists each place an active key or app reaches beside the people, others\' keys read-only, and leaves the rest out', () => {
            fixture.detectChanges();

            expect(recipients().length).toBe(3);
            // A whole-account key shares nothing in particular; revoked, automation and
            // someone else's connection are not shares of yours either.
            expect(aiNames()).toEqual(['ChatGPT', 'Claude Code', 'ChatGPT', 'Cursor']);
            expect(all('sharing-ai-row-kind').map(tag => tag.textContent.trim())).toEqual(['Signs in', 'Key', 'Signs in', 'Key']);
            expect(query('sharing-count').textContent.trim()).toBe('3 grants · 4 AI app places');
            expect(all('share-row-select').length, 'AI rows stay out of the selection').toBe(3);

            // Someone else's key is labelled with who holds it, and offers no revoke.
            const rows = all('sharing-ai-row');
            const cursor = rows[3];
            expect(cursor.querySelector('[data-testid="sharing-ai-row-holder"]').textContent).toContain('sam@acme.io');
            expect(cursor.querySelector('[data-testid="sharing-ai-row-holder"]').textContent).toContain('revoke their share');
            expect(cursor.querySelector('[data-testid="sharing-ai-row-revoke"]')).toBeNull();
            expect(rows[1].querySelector('[data-testid="sharing-ai-row-revoke"]')).not.toBeNull();
        });

        it('shows people, AI apps or both', () => {
            fixture.detectChanges();

            pickType('people');
            expect(recipients().length).toBe(3);
            expect(query('sharing-ai')).toBeNull();
            expect(query('sharing-count').textContent.trim()).toBe('3 grants');

            pickType('ai');
            expect(recipients().length).toBe(0);
            expect(aiNames().length).toBe(4);
            expect(query('sharing-count').textContent.trim()).toBe('4 AI app places');
            expect(lastNavigation().queryParams).toEqual({ email: null, connection: null, type: 'ai' });

            pickType(null);
            expect(component.filterType).toBe('all');
        });

        it('opens on the type the address names', () => {
            openWith({ type: 'ai' });

            expect(component.filterType).toBe('ai');
            expect(recipients().length).toBe(0);
        });

        it('matches app names and holders in the text filter, and the connection filter too', () => {
            fixture.detectChanges();

            type('cursor');
            expect(aiNames()).toEqual(['Cursor']);
            expect(recipients()).toEqual([]);

            type('sam@');
            expect(aiNames()).toEqual(['Cursor']);

            type('');
            pickConnection('c1');
            expect(aiNames()).toEqual(['ChatGPT', 'Claude Code']);
        });

        it('revokes your own key after asking, naming it, and reloads', () => {
            confirmation.confirm.mockImplementation((options: Confirmation) => { options.accept!(); return confirmation; });
            fixture.detectChanges();
            shares.list.mockClear();

            (all('sharing-ai-row')[1].querySelector('[data-testid="sharing-ai-row-revoke"]') as HTMLElement).click();

            expect(confirmArgs().header).toBe('Revoke Claude Code?');
            expect(confirmArgs().message).toContain('s3://media/invoices/');
            expect(mcpTokens.revoke).toHaveBeenCalledWith('k1');
            expect(shares.list).toHaveBeenCalled();
        });

        it('says Disconnect for an app that signs in', () => {
            fixture.detectChanges();

            (all('sharing-ai-row')[0].querySelector('[data-testid="sharing-ai-row-revoke"]') as HTMLElement).click();

            expect(confirmArgs().header).toBe('Disconnect ChatGPT?');
            expect(confirmArgs().acceptLabel).toBe('Disconnect');
        });

        it('takes a key already gone as revoked', () => {
            mcpTokens.revoke.mockReturnValue(throwError(() => ({ status: 404 })));
            confirmation.confirm.mockImplementation((options: Confirmation) => { options.accept!(); return confirmation; });
            fixture.detectChanges();

            component.revokeAi(component.aiRows[1]);
            fixture.detectChanges();

            expect(query('sharing-action-failed')).toBeNull();
        });

        it('lists people only when the keys cannot be read', () => {
            mcpTokens.list.mockReturnValue(throwError(() => ({ status: 500 })));
            fixture.detectChanges();

            expect(recipients().length).toBe(3);
            expect(query('sharing-ai')).toBeNull();
            expect(query('sharing-load-failed')).toBeNull();
            expect(query('sharing-type-filter')).toBeNull();
        });

        it('asks for no keys when MCP is off', () => {
            mcpShown = false;
            fixture.detectChanges();

            expect(mcpTokens.list).not.toHaveBeenCalled();
            expect(tokenPlaces.onMyConnections).not.toHaveBeenCalled();
            expect(query('sharing-ai')).toBeNull();
        });

        it('lists AI apps on a page with no people yet, instead of the empty state', () => {
            shares.list.mockReturnValue(of([]));
            fixture.detectChanges();

            expect(query('sharing-empty-state')).toBeNull();
            expect(aiNames().length).toBe(4);
        });
    });
});
