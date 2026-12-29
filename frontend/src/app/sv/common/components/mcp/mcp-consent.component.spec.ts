import { SuggestedPlaceService } from '../../service/mcp/suggested-place.service';
import { McpTokenScope } from '../../service/dto/McpToken';
import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ActivatedRoute, convertToParamMap, Params, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { McpConsentComponent } from './mcp-consent.component';
import { McpOAuthClientService } from '../../service/mcp/mcp-oauth-client.service';
import { ConsentNavigator } from '../../service/mcp/consent-navigator.service';
import { AuthService } from '../../../../service/auth.service';
import { McpOAuthClient } from '../../service/dto/McpOAuthClient';
import { McpTrustedRedirectService } from '../../service/mcp/mcp-trusted-redirect.service';
import { S3BackendConnectionService } from '../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { ConnectorRegistry } from '../../../storage-manager/connectors/connector-registry.service';
import { S3Connection } from '../../../storage-manager/service/dto/S3Connection';
import { FeaturesService } from '../../../../service/features.service';
import { spyObj } from '../../../../../testing/spy-obj';

const CLAUDE: McpOAuthClient = { clientId: 'abc', name: 'Claude', redirectHosts: ['claude.ai'], loopbackOnly: false };
const ADDED = { id: 'r1', uri: 'https://my-agent.example/cb', host: 'my-agent.example', createdAt: '' };
const CONSENT: Params = { client_id: 'abc', scope: 'mcp:read mcp:write mcp:full', state: 'st-1' };

describe('McpConsentComponent', () => {

    let fixture: ComponentFixture<McpConsentComponent>;
    let component: McpConsentComponent;
    let clients: MockedObject<McpOAuthClientService>;
    let navigator: MockedObject<ConsentNavigator>;
    let connections: MockedObject<S3BackendConnectionService>;
    let trusted: MockedObject<McpTrustedRedirectService>;
    let suggestion: McpTokenScope | null;
    let suggested: { read: ReturnType<typeof vi.fn>; clear: ReturnType<typeof vi.fn> };

    beforeEach(() => { suggestion = null; });

    const prod = { connectionId: 'c1', connectionName: 'Prod', owned: true, permission: 'FULL' } as S3Connection;

    const open = async (params: Params, client: McpOAuthClient = CLAUDE, automations = false) => {
        connections = spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['getConnections']);
        connections.getConnections.mockReturnValue(of([prod]));
        const connector = { listRoots: () => of(['media']), list: () => of([]) };
        clients = spyObj<McpOAuthClientService>('McpOAuthClientService', ['get']);
        clients.get.mockReturnValue(of(client));
        navigator = spyObj<ConsentNavigator>('ConsentNavigator', ['assign', 'post']);
        trusted = spyObj<McpTrustedRedirectService>('McpTrustedRedirectService', ['add']);
        suggested = { read: vi.fn(() => of(suggestion)), clear: vi.fn(() => of(undefined)) };

        await TestBed.configureTestingModule({
            imports: [McpConsentComponent, NoopAnimationsModule],
            providers: [
                // For the untrusted view's link; the stub below still answers ActivatedRoute.
                provideRouter([]),
                { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(params) } } },
                { provide: McpOAuthClientService, useValue: clients },
                { provide: ConsentNavigator, useValue: navigator },
                { provide: McpTrustedRedirectService, useValue: trusted },
                { provide: SuggestedPlaceService, useValue: suggested },
                { provide: AuthService, useValue: { signedInEmail$: of('ada@example.com') } },
                { provide: S3BackendConnectionService, useValue: connections },
                { provide: ConnectorRegistry, useValue: { for: () => connector } },
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => automations && flag === 'AUTOMATIONS' } }
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(McpConsentComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    };

    const el = (testId: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);

    const posted = () => vi.mocked(navigator.post).mock.lastCall[0];

    describe('the address this request sends the code to', () => {

        it('names the requested host, not every registered one, and says the user trusted it', async () => {
            await open(CONSENT, {
                ...CLAUDE, redirectHosts: ['claude.ai', 'my-agent.example'],
                redirectHost: 'my-agent.example', redirectBasis: 'TRUSTED', trustedSince: '2026-10-30T09:00:00Z'
            });

            expect(el('mcp-consent-redirect-hosts')?.textContent).toContain('my-agent.example');
            expect(el('mcp-consent-redirect-hosts')?.textContent).not.toContain('claude.ai');
            expect(el('mcp-consent-trusted-by-you')?.textContent).toContain('You trusted this address yourself');
        });

        it('adds no note for an address every account may use', async () => {
            await open(CONSENT, { ...CLAUDE, redirectHost: 'claude.ai', redirectBasis: 'ALLOWLISTED' });

            expect(el('mcp-consent-trusted-by-you')).toBeNull();
        });
    });

    describe('an address the user does not trust', () => {

        it('names the host and the full address, and loads and sends nothing', async () => {
            await open({ untrusted_redirect_uri: 'https://my-agent.example/oauth/callback' });

            expect(el('mcp-consent-untrusted')?.textContent).toContain('my-agent.example');
            expect(el('mcp-consent-untrusted-uri')?.textContent).toContain('https://my-agent.example/oauth/callback');
            expect(el('mcp-consent-untrusted-mcp')?.getAttribute('href')).toBe('/mcp');
            expect(clients.get).not.toHaveBeenCalled();
            expect(navigator.assign).not.toHaveBeenCalled();
            expect(navigator.post).not.toHaveBeenCalled();
        });

        it('never renders the address as a link', async () => {
            await open({ untrusted_redirect_uri: 'https://my-agent.example/cb' });

            const links = Array.from(fixture.nativeElement.querySelectorAll('a')) as HTMLAnchorElement[];
            expect(links.some(a => a.href.includes('my-agent.example'))).toBe(false);
        });

        const RETRY = '/be/oauth/authorize?response_type=code&client_id=abc';
        const UNTRUSTED: Params = { untrusted_redirect_uri: 'https://my-agent.example/cb', retry: RETRY };

        it('trusts nothing until the host is typed', async () => {
            await open(UNTRUSTED);

            component.typedHost = 'my-agent';
            component.trustAndContinue();
            fixture.detectChanges();

            expect(trusted.add).not.toHaveBeenCalled();
            expect((el('mcp-consent-untrusted-trust') as HTMLButtonElement).disabled).toBe(true);
        });

        it('adds the address and repeats the refused sign-in once the host is typed', async () => {
            await open(UNTRUSTED);
            trusted.add.mockReturnValue(of(ADDED));

            component.typedHost = ' My-Agent.example ';
            component.trustAndContinue();

            expect(trusted.add).toHaveBeenCalledTimes(1);

            expect(trusted.add).toHaveBeenCalledWith('https://my-agent.example/cb');
            expect(navigator.assign).toHaveBeenCalledTimes(1);
            expect(navigator.assign).toHaveBeenCalledWith(RETRY);
        });

        it('never follows a retry that is not the authorize endpoint', async () => {
            await open({ ...UNTRUSTED, retry: 'https://evil.example/x' });
            trusted.add.mockReturnValue(of(ADDED));

            component.typedHost = 'my-agent.example';
            component.trustAndContinue();
            fixture.detectChanges();

            expect(navigator.assign).not.toHaveBeenCalled();
            expect(el('mcp-consent-untrusted-added')).not.toBeNull();
            // Once added the page is a confirmation, not a refusal.
            expect(el('mcp-consent-untrusted-added-title')?.textContent).toContain('Address trusted');
            expect(el('mcp-consent-untrusted')).toBeNull();
        });

        it('says when the list is full', async () => {
            await open(UNTRUSTED);
            trusted.add.mockReturnValue(throwError(() => ({ status: 409 })));

            component.typedHost = 'my-agent.example';
            component.trustAndContinue();
            fixture.detectChanges();

            expect(el('mcp-consent-untrusted-error')?.textContent).toContain('Remove one');
            expect(navigator.assign).not.toHaveBeenCalled();
        });

        it('names the account the address would be added to', async () => {
            await open(UNTRUSTED);

            expect(el('mcp-consent-untrusted-account')?.textContent).toContain('ada@example.com');
        });

        it('refuses an address the server would not trust, without offering to add it', async () => {
            await open({ untrusted_redirect_uri: 'https://good.example%2eevil.example/cb' });

            expect(el('mcp-consent-invalid')).not.toBeNull();
        });

        it('says the link cannot be used when the address is not a URL', async () => {
            await open({ untrusted_redirect_uri: 'not a url' });

            expect(el('mcp-consent-invalid')).not.toBeNull();
            expect(el('mcp-consent-untrusted')).toBeNull();
        });
    });

    describe('the sign-in hand-off', () => {

        it('navigates the whole page to the authorize request it was handed', async () => {
            await open({ continue: '/be/oauth/authorize?client_id=abc&state=x' });

            expect(navigator.assign).toHaveBeenCalledTimes(1);

            expect(navigator.assign).toHaveBeenCalledWith('/be/oauth/authorize?client_id=abc&state=x');
            expect(clients.get).not.toHaveBeenCalled();
            expect(el('mcp-consent-redirecting')).not.toBeNull();
        });

        for (const value of ['//evil.com', 'https://evil', '/be/oauth/authorizeX?a=1', '/be/oauth/authorize/../x?a=1']) {
            it(`never navigates to ${value}, and says the link can't be used`, async () => {
                await open({ continue: value });

                expect(navigator.assign).not.toHaveBeenCalled();
                expect(navigator.post).not.toHaveBeenCalled();
                expect(el('mcp-consent-invalid')).not.toBeNull();
            });
        }

        it('treats an empty continue as a refusal, not as the consent screen', async () => {
            await open({ continue: '', ...CONSENT });

            expect(navigator.assign).not.toHaveBeenCalled();
            expect(clients.get).not.toHaveBeenCalled();
            expect(el('mcp-consent-invalid')).not.toBeNull();
        });
    });

    describe('the consent screen', () => {

        for (const [missing, params] of [
            ['state', { client_id: 'abc', scope: 'mcp:read' }],
            ['client_id', { scope: 'mcp:read', state: 'st-1' }]
        ] as [
            string,
            Params
        ][]) {
            it(`refuses a link with no ${missing}`, async () => {
                await open(params);

                expect(clients.get).not.toHaveBeenCalled();
                expect(el('mcp-consent-invalid')).not.toBeNull();
            });
        }

        it('shows the client name as self-declared, where approving leads, and who is approving', async () => {
            await open(CONSENT);

            expect(clients.get).toHaveBeenCalledWith('abc', 'st-1');
            expect(el('mcp-consent-client-name')!.textContent).toContain('Claude');
            expect(el('mcp-consent-self-declared')!.textContent).toContain('chosen by the app itself');
            expect(el('mcp-consent-redirect-hosts')!.textContent).toContain('Approving sends you back to claude.ai');
            expect(el('mcp-consent-account')!.textContent).toContain('ada@example.com');
            expect(el('mcp-consent-started-here')!.textContent).toContain('If you didn’t, deny');
        });

        it('names the host that publishes a metadata document client', async () => {
            await open(CONSENT, { ...CLAUDE, documentHost: 'claude.ai' });

            expect(el('mcp-consent-document-host')!.textContent).toContain('details from claude.ai');
        });

        it('names no publishing host for a client that registered', async () => {
            await open(CONSENT);

            expect(el('mcp-consent-document-host')).toBeNull();
        });

        it('warns that approval reaches a program on this computer when every redirect is loopback', async () => {
            await open(CONSENT, { ...CLAUDE, redirectHosts: ['127.0.0.1'], loopbackOnly: true });

            expect(el('mcp-consent-loopback')!.textContent).toContain('a program on this computer');
        });

        it('shows no loopback warning for a web callback', async () => {
            await open(CONSENT);

            expect(el('mcp-consent-loopback')).toBeNull();
        });

        it('starts at what the app asked for, and shows nothing it did not ask for', async () => {
            await open({ ...CONSENT, scope: 'mcp:read files:list files:read' });

            expect(component.form.controls.filePermissions.value).toEqual(['LIST', 'OPEN']);
            expect(el('mcp-permission-preset-read-only')).not.toBeNull();
            expect(el('mcp-permission-preset-full')).toBeNull();
            expect(el('mcp-permission-preset-write-only')).toBeNull();
        });

        it('offers only Write to an app that asked to write only', async () => {
            await open({ ...CONSENT, scope: 'files:write' });

            expect(component.offeredPermissions).toEqual(['WRITE']);
            expect(el('mcp-permission-preset-write-only')).not.toBeNull();
            expect(el('mcp-permission-preset-read-only')).toBeNull();
            expect(el('mcp-permission-create-only')).not.toBeNull();
        });

        it('lets the user narrow the request', async () => {
            await open({ ...CONSENT, scope: 'files:list files:read files:write files:delete' });
            el('mcp-permission-preset-write-only')!.click();

            el('mcp-consent-approve')!.click();

            expect(posted().filter(([name]) => name === 'scope')).toEqual([['scope', 'files:write']]);
        });

        it('refuses to approve a permission it did not offer even when the control holds one', async () => {
            await open({ ...CONSENT, scope: 'files:list' });
            component.form.controls.filePermissions.setValue(['LIST', 'REPLACE_AND_DELETE']);

            component.approve();

            expect(navigator.post).not.toHaveBeenCalled();
        });

        it('refuses to approve an empty set', async () => {
            await open(CONSENT);
            component.form.controls.filePermissions.setValue([]);

            component.approve();

            expect(navigator.post).not.toHaveBeenCalled();
        });

        describe('history', () => {

            const HISTORY_ASKED = { ...CONSENT, scope: 'files:list files:read files:history files:purge' };

            it('shows no History choice to an app that did not ask for history', async () => {
                await open({ ...CONSENT, scope: 'files:list files:read' });

                expect(el('mcp-history')).toBeNull();
            });

            it('offers the history the app asked for unticked, and sends none unless the user picks it', async () => {
                await open(HISTORY_ASKED);

                expect(el('mcp-history')).not.toBeNull();
                expect(component.form.controls.history.value).toBe('NONE');
                expect(component.form.controls.filePermissions.value).toEqual(['LIST', 'OPEN']);
                el('mcp-consent-approve')!.click();

                expect(posted().filter(([name]) => name === 'scope'))
                    .toEqual([['scope', 'files:list'], ['scope', 'files:read']]);
            });

            it('sends both history scopes once the user picks See and permanently delete', async () => {
                await open(HISTORY_ASKED);
                component.form.controls.history.setValue('PURGE');

                el('mcp-consent-approve')!.click();

                expect(posted().filter(([name]) => name === 'scope')).toEqual([
                    ['scope', 'files:list'], ['scope', 'files:read'], ['scope', 'files:history'], ['scope', 'files:purge']
                ]);
            });

            it('offers no permanent delete to an app that asked only to see history', async () => {
                await open({ ...CONSENT, scope: 'files:list files:history' });

                expect(component.historyOptions.map(option => option.value)).toEqual(['NONE', 'SEE']);
                component.form.controls.history.setValue('PURGE');
                component.approve();

                expect(navigator.post).not.toHaveBeenCalled();
            });
        });

        it('approves with one files: scope per permission and the default 90 days', async () => {
            await open({ ...CONSENT, scope: 'mcp:read files:list files:read' });

            el('mcp-consent-approve')!.click();

            expect(posted()).toEqual([
                ['client_id', 'abc'], ['state', 'st-1'], ['scope', 'files:list'], ['scope', 'files:read'],
                ['expires_in_days', '90']
            ]);
        });

        it('offers no automations choice while automations are off', async () => {
            await open(CONSENT);

            expect(el('mcp-automations-choice')).toBeNull();
            component.approve();
            expect(posted().map(([name]) => name)).not.toContain('automations');
        });

        it('sends the automations permission chosen, apart from the file permissions', async () => {
            await open(CONSENT, CLAUDE, true);
            const manage = Array.from(el('mcp-automations-choice')!.querySelectorAll<HTMLElement>('.p-togglebutton'))
                .find(option => option.textContent?.includes('See and manage them'));
            manage!.click();

            component.approve();

            expect(posted()).toContainEqual(['scope', 'files:list']);
            expect(posted()).toContainEqual(['automations', 'manage']);
        });

        it('approves with a narrower set and a shorter expiry', async () => {
            await open(CONSENT);
            component.form.patchValue({ filePermissions: ['LIST', 'OPEN', 'WRITE'], expiryPreset: '30d' });

            component.approve();

            expect(posted()).toEqual([
                ['client_id', 'abc'], ['state', 'st-1'], ['scope', 'files:list'], ['scope', 'files:read'],
                ['scope', 'files:write'], ['expires_in_days', '30']
            ]);
        });

        it('sends the 1 year preset as 365 days', async () => {
            await open(CONSENT);
            component.form.patchValue({ expiryPreset: '1y' });

            component.approve();

            expect(posted()).toContainEqual(['expires_in_days', '365']);
        });

        it('sends a custom number of days as typed', async () => {
            await open(CONSENT);
            component.form.patchValue({ expiryPreset: 'custom' });
            fixture.detectChanges();
            const input = el('mcp-consent')!.querySelector<HTMLInputElement>('#mcp-consent-custom-days')!;
            input.value = '11';
            input.dispatchEvent(new Event('input'));

            component.approve();

            expect(posted()).toContainEqual(['expires_in_days', '11']);
        });

        it('ignores an unfilled custom number once a preset is chosen again', async () => {
            await open(CONSENT);
            component.form.patchValue({ expiryPreset: 'custom' });
            component.form.patchValue({ expiryPreset: '30d' });

            component.approve();

            expect(posted()).toContainEqual(['expires_in_days', '30']);
        });

        it('asks for a number of days when custom is left empty', async () => {
            await open(CONSENT);
            component.form.patchValue({ expiryPreset: 'custom' });
            fixture.detectChanges();

            expect(el('mcp-consent-days-required')).toBeNull();
            component.approve();
            fixture.detectChanges();

            expect(navigator.post).not.toHaveBeenCalled();
            expect(el('mcp-consent-days-required')).not.toBeNull();
        });

        for (const days of [0, 366, 2.5]) {
            it(`does not approve a custom ${days} days`, async () => {
                await open(CONSENT);
                component.form.patchValue({ expiryPreset: 'custom', customDays: days });
                fixture.detectChanges();

                component.approve();
                fixture.detectChanges();

                expect(navigator.post).not.toHaveBeenCalled();
                expect(el('mcp-consent-days-range')).not.toBeNull();
                expect(el('mcp-consent-days-required')).toBeNull();
            });
        }

        describe('where the app works', () => {

            const limit = () => {
                component.placesField!.reach.setValue('some');
                fixture.detectChanges();
            };

            // An unchanged consent is what the server has always read as the whole account.
            it('posts no places for every connection, and loads none', async () => {
                await open(CONSENT);

                component.approve();

                expect(posted().map(([name]) => name)).not.toContain('connection_scopes');
                expect(connections.getConnections).not.toHaveBeenCalled();
            });

            it('posts the places as one field in the token API\'s shape', async () => {
                await open(CONSENT);
                limit();
                component.placesField!.places.at(0).patchValue({ bucket: 'media', keyPrefix: '/team' });
                component.placesField!.addPlace();
                component.placesField!.places.at(1).patchValue({ connectionId: 'c1', bucket: 'logs' });

                el('mcp-consent-approve')!.click();

                expect(posted()).toContainEqual(['connection_scopes', JSON.stringify([
                        { connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' },
                        { connectionId: 'c1', bucket: 'logs' }
                    ])]);
            });

            it('does not post while a place would be refused, and says why', async () => {
                await open(CONSENT);
                limit();
                component.placesField!.places.at(0).patchValue({ keyPrefix: 'team' });

                component.approve();
                fixture.detectChanges();

                expect(navigator.post).not.toHaveBeenCalled();
                expect(el('mcp-scope-error')!.textContent).toContain('A folder needs a bucket.');
            });

            // Implicit submission would approve the grant with whatever the folder held mid-typing.
            it('keeps Enter in a place\'s text field from submitting the consent', async () => {
                await open(CONSENT);
                limit();
                const enter = () => new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });

                const inField = enter();
                fixture.nativeElement.querySelector('#mcp-scope-prefix-0').dispatchEvent(inField);
                const onButton = enter();
                el('mcp-scope-add')!.dispatchEvent(onButton);

                expect(inField.defaultPrevented).toBe(true);
                expect(onButton.defaultPrevented).toBe(false);
            });

            it('opens on the place the explorer suggested, and forgets it once sent', async () => {
                suggestion = { connectionId: 'c1', bucket: 'media', keyPrefix: 'invoices/2026/' };
                await open(CONSENT);
                fixture.detectChanges();
                await fixture.whenStable();
                fixture.detectChanges();

                expect(component.placesField!.reach.value).toBe('some');
                expect(component.placesField!.places.at(0).getRawValue())
                    .toEqual({ connectionId: 'c1', bucket: 'media', keyPrefix: 'invoices/2026/' });
                expect(el('mcp-consent-suggested')!.textContent).toContain('Suggested from the explorer');

                component.approve();

                expect(suggested.clear).toHaveBeenCalled();
                expect(posted()).toContainEqual(['connection_scopes', JSON.stringify([
                    { connectionId: 'c1', bucket: 'media', keyPrefix: 'invoices/2026/' }])]);
            });

            it('goes back to every connection when the suggestion is cleared', async () => {
                suggestion = { connectionId: 'c1', bucket: 'media' };
                await open(CONSENT);
                fixture.detectChanges();
                el('mcp-consent-suggested-clear')!.click();
                fixture.detectChanges();

                expect(component.placesField!.reach.value).toBe('all');
                expect(el('mcp-consent-suggested')).toBeNull();
                expect(suggested.clear).toHaveBeenCalledTimes(1);
                component.approve();
                expect(posted().map(([name]) => name)).not.toContain('connection_scopes');
            });

            it('posts no places on denial, even when some are listed', async () => {
                await open(CONSENT);
                limit();

                component.deny();

                expect(posted()).toEqual([['client_id', 'abc'], ['state', 'st-1']]);
            });

            it('speaks of the app rather than a token', async () => {
                await open(CONSENT);
                connections.getConnections.mockReturnValue(of([]));
                limit();

                expect(el('mcp-scope-no-connections')!.textContent).toContain('limit this app to');
            });
        });

        it('denies with the same POST and no scope', async () => {
            await open(CONSENT);

            el('mcp-consent-deny')!.click();

            expect(posted()).toEqual([['client_id', 'abc'], ['state', 'st-1']]);
        });

        // The state is single-use: a second POST could only fail, after the first had already gone.
        it('submits once', async () => {
            await open(CONSENT);

            component.approve();
            component.approve();
            component.deny();

            expect(navigator.post).toHaveBeenCalledTimes(1);
        });

        it('says the link can\'t be used when the client is unknown (404)', async () => {
            await open(CONSENT);
            clients.get.mockReturnValue(throwError(() => ({ status: 404 })));

            component.loadClient();
            fixture.detectChanges();

            expect(el('mcp-consent-invalid')).not.toBeNull();
            expect(el('mcp-consent-approve')).toBeNull();
            expect(el('mcp-consent-retry')).toBeNull();
        });

        it('offers a retry, and no approval, when the client details fail to load', async () => {
            await open(CONSENT);
            clients.get.mockReturnValue(throwError(() => ({ status: 500 })));
            component.loadClient();
            fixture.detectChanges();

            expect(el('mcp-consent-load-failed')).not.toBeNull();
            expect(el('mcp-consent-approve')).toBeNull();

            clients.get.mockReturnValue(of(CLAUDE));
            el('mcp-consent-retry')!.click();
            fixture.detectChanges();

            expect(el('mcp-consent-approve')).not.toBeNull();
        });

        // The server always lists at least one permission, so a link without one did not come from it.
        it('treats a request offering no permission of ours as a link that can\'t be used', async () => {
            await open({ ...CONSENT, scope: 'openid' });

            expect(clients.get).not.toHaveBeenCalled();
            expect(el('mcp-consent-invalid')).not.toBeNull();
            expect(el('mcp-consent-approve')).toBeNull();
        });
    });
});
