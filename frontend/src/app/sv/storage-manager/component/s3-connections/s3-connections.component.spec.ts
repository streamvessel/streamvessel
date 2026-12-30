import type { Mock, MockedObject } from 'vitest';
import { NEW_CONNECTION_FROM_MENU, NewConnectionRequests } from '../../service/new-connection-requests.service';
import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { ServerConfigStateService } from '../../../../service/server-config/server-config-state.service';
import { configServing } from '../../../../service/server-config/server-features.testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { of, throwError, Subject, BehaviorSubject } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import { ActivatedRoute, Router } from '@angular/router';
import { ConfirmationService, MessageService } from 'primeng/api';
import { DialogService } from 'primeng/dynamicdialog';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { TabsModule } from 'primeng/tabs';
import { S3ConnectionsComponent } from './s3-connections.component';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { AnalyticsService, DialogSource } from '../../../../service/analytics.service';
import { ShareDialogService } from '../../share/share-dialog.service';
import { GitHubConnectDialogService } from '../github-connect/github-connect-dialog.service';
import { RecordingsConnectDialogService } from '../recordings-connect/recordings-connect-dialog.service';
import { RecordingsArchiveDialogService } from '../recordings-archive/recordings-archive-dialog.service';
import { ConnectionActivityDialogService } from '../connection-activity/connection-activity-dialog.service';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { S3ConnectionComponent } from '../s3-connection/s3-connection.component';
import { S3LocalConnectionComponent } from '../s3-local-connection/s3-local-connection.component';
import { AddConnectionComponent } from '../add-connection/add-connection.component';
import { ConnectionShareService } from '../../connectors/s3/backend/connection-share.service';
import { ConnectionShare, PendingInvitation } from '../../service/dto/connection-share';
import { Connection } from '../../service/dto/connection';
import { FeaturesService } from '../../../../service/features.service';
import { AuthService, AccountAccess } from '../../../../service/auth.service';
import { AccountCopyLeftBehindError, PromoteConnectionService, UnreachableFromAccountError, UnsupportedForAccountError } from '../../service/promote-connection.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { PackagedOriginAccessService } from '../../../../service/packaged-origin-access.service';
import { environment } from '../../../../../environments/environment';
import { isWebDavConnection } from '../../service/dto/connection';
import { WebDavConnectionComponent } from '../webdav-connection/webdav-connection.component';
import { HostAccessService } from '../../service/host-access.service';
import { S3StateService } from '../../service/s3-state.service';
import { MaintenanceResultStore } from '../../service/maintenance-result.store';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { EXPOSURE_SAVE_LIMIT, ExposureReport, MaintenanceService } from '../../service/maintenance.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { spyObj } from '../../../../../testing/spy-obj';
import type { ExplorerPanesService } from '../../service/explorer-panes.service';

import { thisPcConnection } from '../../connectors/disk/disk-enabled';
describe('S3ConnectionsComponent', () => {
    let flags: Record<string, boolean>;
    let originalGithub: typeof environment.github;
    let component: S3ConnectionsComponent;
    let fixture: ComponentFixture<S3ConnectionsComponent>;
    let connService: MockedObject<DynamicS3ConnectionService>;
    let analytics: MockedObject<AnalyticsService>;
    let dialog: MockedObject<DialogService>;
    let githubDialog: MockedObject<GitHubConnectDialogService>;
    let githubCloses: Subject<unknown>[];
    let recordingsConnectDialog: MockedObject<RecordingsConnectDialogService>;
    let recordingsCloses: Subject<unknown>[];
    let recordingsArchiveDialog: MockedObject<RecordingsArchiveDialogService>;
    let activityDialog: MockedObject<ConnectionActivityDialogService>;
    let router: MockedObject<Router>;
    let shares: MockedObject<ConnectionShareService>;
    let auth: MockedObject<AuthService>;
    let signedIn$: BehaviorSubject<boolean>;
    let promote: MockedObject<PromoteConnectionService>;
    let messages: MockedObject<AppMessagesService>;
    let confirmations: {
        accept: () => void;
        message: string;
    }[];
    let toasts: MockedObject<MessageService>;
    let originAccess: MockedObject<PackagedOriginAccessService>;
    let closes: Subject<unknown>[];
    let accountAccess$: BehaviorSubject<AccountAccess>;
    let confirmation: MockedObject<ConfirmationService>;
    let stateService: MockedObject<S3StateService>;
    let maintenanceStore: MaintenanceResultStore;
    let hostAccess: MockedObject<HostAccessService>;
    let maintenanceService: MockedObject<MaintenanceService>;
    let shareDialog: MockedObject<ShareDialogService>;

    const owned = { connectionId: 'c1', connectionName: 'Mine', owned: true, permission: 'FULL' } as S3Connection;
    const shared = { connectionId: 'c2', connectionName: 'Theirs', owned: false, ownerEmail: 'anna@acme.io',
        permission: 'READ', bucketPath: 'media/marketing/',
        scopes: [{ shareId: 's1', bucket: 'media', keyPrefix: 'marketing/', permission: 'READ' }] } as S3Connection;

    afterEach(() => { environment.github = originalGithub; });

    beforeEach(() => {
        originalGithub = environment.github;
        environment.github = { clientId: 'test-client', appSlug: 'test-app' };
        flags = Object.fromEntries(Object.entries(environment.features).map(([flag, state]) => [flag, state === 'on']));
        connService = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', [
            'getConnections', 'listConnections', 'deleteConnection', 'getBuckets', 'createConnection'
        ]);
        listed([]);
        analytics = spyObj<AnalyticsService>('AnalyticsService', [
            'trackConnectionDialogOpened', 'trackConnectionPickerOpened', 'trackAccountPanelShown', 'trackAccountPanelCtaClicked',
            'trackExposureCheck', 'trackSignInPromptShown', 'trackSignInPromptClicked', 'trackSignInPromptDismissed'
        ]);
        dialog = spyObj<DialogService>('DialogService', ['open']);
        closes = [];
        dialog.open.mockImplementation(() => {
            const answer = new Subject<unknown>();
            closes.push(answer);
            return { onClose: answer } as any;
        });
        githubDialog = spyObj<GitHubConnectDialogService>('GitHubConnectDialogService', ['open']);
        githubCloses = [];
        githubDialog.open.mockImplementation(() => {
            const answer = new Subject<unknown>();
            githubCloses.push(answer);
            return { onClose: answer } as any;
        });
        recordingsConnectDialog = spyObj<RecordingsConnectDialogService>('RecordingsConnectDialogService', ['open']);
        recordingsCloses = [];
        recordingsConnectDialog.open.mockImplementation(() => {
            const answer = new Subject<unknown>();
            recordingsCloses.push(answer);
            return { onClose: answer } as any;
        });
        recordingsArchiveDialog = spyObj<RecordingsArchiveDialogService>('RecordingsArchiveDialogService', ['open']);
        activityDialog = spyObj<ConnectionActivityDialogService>('ConnectionActivityDialogService', ['open']);
        router = spyObj<Router>('Router', ['navigate'], { url: '/s3-connections' });
        shares = spyObj<ConnectionShareService>('ConnectionShareService', ['list', 'pending', 'accept', 'decline']);
        shares.list.mockReturnValue(of([]));
        shares.pending.mockReturnValue(of([]));
        accountAccess$ = new BehaviorSubject<AccountAccess>('signed-out');
        signedIn$ = new BehaviorSubject<boolean>(false);
        // Derived the way AuthService derives it, so driving accountAccess$ drives both.
        const accountReady$ = accountAccess$.pipe(filter(state => state !== 'waiting'), map(state => state === 'ready'));
        auth = spyObj<AuthService>('AuthService', ['login', 'recheckAccountAccess'], { accountAccess$, accountReady$, signedIn$ });
        originAccess = spyObj<PackagedOriginAccessService>('PackagedOriginAccessService', ['ensureOrigins']);
        originAccess.ensureOrigins.mockResolvedValue(true);
        promote = spyObj<PromoteConnectionService>('PromoteConnectionService', ['promote']);
        promote.promote.mockReturnValue(of({ connection: {} as S3Connection, corsOutcomes: [] }));
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showWarn', 'showSuccess', 'showError']);
        toasts = spyObj<MessageService>('MessageService', ['add']);
        confirmations = [];
        confirmation = spyObj<ConfirmationService>('ConfirmationService', ['confirm']);
        confirmation.confirm.mockImplementation((c: any) => {
            confirmations.push(c);
            return confirmation;
        });
        stateService = spyObj<S3StateService>('S3StateService', ['clearConnectionState']);
        stateService.clearConnectionState.mockResolvedValue();
        maintenanceService = spyObj<MaintenanceService>('MaintenanceService', ['checkExposure']);
        shareDialog = spyObj<ShareDialogService>('ShareDialogService', ['open', 'openForConnection']);
        shareDialog.openForConnection.mockReturnValue({ onClose: of(null) } as any);

        TestBed.configureTestingModule({
            declarations: [S3ConnectionsComponent],
            imports: [TableModule, TagModule, TabsModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: connService },
                { provide: ConfirmationService, useValue: confirmation },
                { provide: PromoteConnectionService, useValue: promote },
                { provide: PackagedOriginAccessService, useValue: originAccess },
                { provide: AppMessagesService, useValue: messages },
                { provide: DialogService, useValue: dialog },
                { provide: Router, useValue: router },
                { provide: AnalyticsService, useValue: analytics },
                { provide: ShareDialogService, useValue: shareDialog },
                { provide: GitHubConnectDialogService, useValue: githubDialog },
                { provide: RecordingsConnectDialogService, useValue: recordingsConnectDialog },
                { provide: RecordingsArchiveDialogService, useValue: recordingsArchiveDialog },
                { provide: ConnectionActivityDialogService, useValue: activityDialog },
                { provide: ConnectionShareService, useValue: shares },
                { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
                { provide: MessageService, useValue: toasts },
                { provide: FeaturesService, useValue: { isEnabled: (f: string) => !!flags[f] } },
                { provide: AuthService, useValue: auth },
                { provide: S3StateService, useValue: stateService },
                { provide: MaintenanceResultStore, useValue: (maintenanceStore = new MaintenanceResultStore(new FakeKeyValueStorage())) },
                // Stubbed rather than real: the real one reaches HostPermissions, which
                // has no provider here and is a target-specific adapter besides. What it
                // is asked on deletion is covered in host-access.service.spec.ts.
                { provide: HostAccessService, useValue: (hostAccess = spyObj<HostAccessService>('HostAccessService', ['release', 'releaseAfterEdit', 'releaseUnsaved'])) },
                { provide: MaintenanceService, useValue: maintenanceService },
                // Backs OnboardingStateService, which the component reads the banner dismissal from.
                { provide: KeyValueStorage, useClass: FakeKeyValueStorage },
            ]
        });
        // The component provides its own DialogService and ConfirmationService, which
        // would otherwise shadow the spies.
        TestBed.overrideComponent(S3ConnectionsComponent, {
            remove: { providers: [ConfirmationService] },
            add: { providers: [
                    { provide: DialogService, useValue: dialog },
                    { provide: ConfirmationService, useValue: confirmation },
                ] },
        });
        fixture = TestBed.createComponent(S3ConnectionsComponent);
        component = fixture.componentInstance;
    });

    const webdavRow = () => ({
        connectionId: 'w1', connectionName: 'Home cloud', connector: 'webdav',
        baseUrl: 'https://cloud.example.com', username: 'alice', provider: 'nextcloud',
        type: ConnectionTypeEnum.local,
    }) as any;

    const grant = (over: Partial<ConnectionShare>) => ({
        shareId: 'x', connectionId: 'c1', recipientEmail: 'bob@acme.io', bucket: '', keyPrefix: '',
        permission: 'READ', createdAt: '2026-08-01T00:00:00Z', notifiedAt: null, notifyStatus: 'SENT',
        ...over,
    }) as ConnectionShare;

    const result = (connections: S3Connection[], accountFailed = false) => ({ connections, accountFailed });
    const listed = (connections: S3Connection[], accountFailed = false) => connService.listConnections.mockReturnValue(of(result(connections, accountFailed)));

    const device = { connectionId: 'd1', connectionName: 'On this laptop', type: 'local' } as S3Connection;
    const cloud = { connectionId: 'k1', connectionName: 'In the account', type: 'cloud', owned: true } as S3Connection;
    const legacy = { connectionId: 'l1', connectionName: 'Saved long ago' } as S3Connection;

    const listing = (connections: S3Connection[]) => {
        listed(connections);
        component.ngOnInit();
    };

    const packaged = (run: () => void, target = 'extension') => {
        const original = environment.target;
        (environment as any).target = target;
        try {
            run();
        }
        finally {
            (environment as any).target = original;
        }
    };

    describe('the tab bar for a target with an account', () => {

        beforeEach(() => {
            flags['DISABLE_LOGIN'] = false;
            flags['RECEIVE_SHARED_CONNECTIONS'] = true;
        });

        it('is absent on the web, which has no connections on this device', () => {
            expect(component.showAllTabs).toBe(false);
        });

        it('is absent while the target hides login, which is what makes the account tabs empty', () => {
            flags['DISABLE_LOGIN'] = true;
            packaged(() => expect(component.showAllTabs).toBe(false));
        });

        it('is absent on desktop, which has no client token to sign in with', () => {
            packaged(() => expect(component.showAllTabs).toBe(false), 'desktop');
        });

        it('is present once a packaged target can reach an account', () => {
            packaged(() => expect(component.showAllTabs).toBe(true));
        });

        it('withholds Shared with me until shares can arrive at all', () => {
            flags['RECEIVE_SHARED_CONNECTIONS'] = false;
            packaged(() => expect(component.showSharedTab).toBe(false));
        });

        it('offers Shared with me once they can', () => {
            packaged(() => expect(component.showSharedTab).toBe(true));
        });

        it('opens on All even for a user who owns nothing', () => {
            packaged(() => {
                listed([shared]);
                component.ngOnInit();

                expect(component.activeTabIndex).toBe(0);
            });
        });
    });

    describe('the Activity button', () => {

        const button = () => fixture.nativeElement.querySelectorAll('[data-testid="connection-row-activity"]') as NodeListOf<HTMLElement>;

        it('is offered on an account S3 or Azure connection the user owns only', () => {
            expect(component.offersActivity(cloud)).toBe(true);
            expect(component.offersActivity(device)).toBe(false);
            expect(component.offersActivity(legacy)).toBe(false);
            expect(component.offersActivity({ ...cloud, owned: false })).toBe(false);
            expect(component.offersActivity(shared)).toBe(false);
            expect(component.offersActivity(webdavRow())).toBe(false);
            expect(component.offersActivity({ ...cloud, connector: 'azure' } as unknown as S3Connection)).toBe(true);
            expect(component.offersActivity({ ...cloud, connector: 'zoom' } as unknown as S3Connection)).toBe(false);
        });

        it('shows on the owned account row and opens that connection\'s activity', () => {
            listing([cloud, device]);
            fixture.detectChanges();

            expect(button().length).toBe(1);
            expect(button()[0].getAttribute('aria-label')).toBe('Activity on In the account');

            button()[0].click();
            expect(activityDialog.open).toHaveBeenCalledWith({ connectionId: 'k1', connectionName: 'In the account' });
        });

        it('opens nothing for a connection it is not offered on', () => {
            component.onActivity(device);
            component.onActivity(shared);
            expect(activityDialog.open).not.toHaveBeenCalled();
        });
    });

    describe('the All tab', () => {

        const packagedFixture = (connections: S3Connection[], accountFailed = false) => {
            (environment as any).target = 'extension';
            flags['DISABLE_LOGIN'] = false;
            flags['RECEIVE_SHARED_CONNECTIONS'] = true;
            listed(connections, accountFailed);
            // Rebuilt after the target, not before: the component reads sharingEnabled in a field
            // initialiser, and the extension now answers it from the flag like the web does.
            fixture = TestBed.createComponent(S3ConnectionsComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();
            component.ngOnInit();
            fixture.detectChanges();
        };

        let originalTarget: string;

        beforeEach(() => {
            originalTarget = environment.target;
            accountAccess$.next('ready');
        });
        afterEach(() => (environment as any).target = originalTarget);

        const labels = (testId: string) => Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${testId}"]`) as NodeListOf<HTMLElement>)
            .map(el => el.getAttribute('label') ?? (el as any).label ?? null);

        const texts = (testId: string) => Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${testId}"]`) as NodeListOf<HTMLElement>)
            .map(el => el.textContent.trim());

        it('names the kind of a connection that is not on this device', () => {
            packagedFixture([device, cloud, shared]);

            expect(texts('connection-row-kind')).toEqual(['Cloud', 'Shared']);
        });

        // The picker draws the same chip under the same rule; marking every row of an
        // all-cloud account here and none there would contradict itself in one session.
        it('names no kind when every connection is held the same way', () => {
            packagedFixture([cloud, { ...cloud, connectionId: 'k2' } as S3Connection]);

            expect(texts('connection-row-kind')).toEqual([]);
        });

        it('names the type of every row once the list holds more than one type', () => {
            const webdav = { connectionId: 'w1', connectionName: 'NAS', connector: 'webdav',
                baseUrl: 'https://nas.example.com', username: 'u', type: ConnectionTypeEnum.local } as unknown as S3Connection;
            packagedFixture([device, webdav]);

            expect(texts('connection-row-type')).toEqual(['S3', 'WebDAV']);
        });

        it('names no type when every connection is the same type', () => {
            packagedFixture([device, cloud]);

            expect(texts('connection-row-type')).toEqual([]);
        });

        it('offers one Add connection button', () => {
            packagedFixture([]);

            expect(fixture.nativeElement.querySelectorAll('[data-testid="add-connection-button"]').length).toBe(1);
        });

        it('opens the GitHub dialog for the GitHub tile and refreshes the list when it closes', () => {
            flags['GITHUB'] = true;
            packagedFixture([]);
            connService.listConnections.mockClear();

            component.createNewConnection('connections_list', ConnectionTypeEnum.local);
            closes[closes.length - 1].next({ type: 'github', place: ConnectionTypeEnum.local });
            githubCloses[githubCloses.length - 1].next('new-id');

            expect(githubDialog.open).toHaveBeenCalledWith(undefined);
            expect(connService.listConnections).toHaveBeenCalled();
        });

        // GitHub deletes a rejected token, and there is nothing on such a connection to
        // edit — without this the only way back is deleting it and starting over.
        describe('signing a GitHub connection back in', () => {

            const github = { connectionId: 'g1', connectionName: 'My repos', connector: 'github',
                account: 'octocat', owned: true } as unknown as S3Connection;

            it('offers the row a way back', () => {
                flags['GITHUB'] = true;
                packagedFixture([github]);

                expect(fixture.nativeElement.querySelector('[data-testid="connection-row-github-signin"]'))
                    .not.toBeNull();
            });

            it('offers it on nothing else', () => {
                flags['GITHUB'] = true;
                packagedFixture([device]);

                expect(fixture.nativeElement.querySelector('[data-testid="connection-row-github-signin"]'))
                    .toBeNull();
            });

            it('offers nothing while the flag is off', () => {
                flags['GITHUB'] = false;
                packagedFixture([github]);

                expect(fixture.nativeElement.querySelector('[data-testid="connection-row-github-signin"]'))
                    .toBeNull();
            });

            it('names the connection it is signing in, so the token lands on that one', () => {
                flags['GITHUB'] = true;
                packagedFixture([github]);
                connService.listConnections.mockClear();

                component.onReauthorizeGithub(github);
                githubCloses[githubCloses.length - 1].next('g1');

                expect(githubDialog.open).toHaveBeenCalledWith({ connectionId: 'g1', connectionName: 'My repos' });
                expect(connService.listConnections).toHaveBeenCalled();
            });
        });

        describe('a Webex connection', () => {

            const webex = { connectionId: 'w1', connectionName: 'Team Webex', connector: 'webex', type: 'cloud',
                account: 'a@acme.io', grantKind: 'personal', grantStatus: 'revoked',
                owned: true } as unknown as S3Connection;
            const row = (testId: string) => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);

            it('follows its own flag, not Zoom\'s', () => {
                flags['ZOOM'] = true;
                flags['WEBEX'] = false;
                packagedFixture([webex]);
                expect(row('connection-row-recordings-signin')).toBeNull();
            });

            it('signs in again through the Webex dialog, in Webex\'s words', () => {
                flags['WEBEX'] = true;
                packagedFixture([webex]);

                expect(row('connection-row-recordings-signin')).not.toBeNull();
                expect(component.recordingsSignInLabel(webex)).toBe('Webex stopped accepting this connection: sign in again');
                component.onReauthorizeRecordings(webex);
                expect(recordingsConnectDialog.open).toHaveBeenCalledWith({ connector: 'webex', connectionId: 'w1', connectionName: 'Team Webex', grantKind: 'personal' });
            });
        });

        // The storage provider manages a federated connection.
        describe('a federated connection', () => {

            const federated = { connectionId: 'f1', connectionName: 'Acme storage', connector: 's3', type: 'cloud',
                                serviceEndpoint: 'https://s3.acme.example', accessKey: '', secretKey: '',
                                credentialMode: 'federated', owned: true } as S3Connection;
            const storedKey = { ...federated, connectionId: 'k1', connectionName: 'Mine', credentialMode: 'stored-key' } as S3Connection;
            const older = { ...federated, connectionId: 'o1', connectionName: 'Old', credentialMode: undefined } as S3Connection;
            const rowOf = (name: string) =>
                fixture.nativeElement.querySelector(`[data-testid="connection-row"][data-connection-name="${name}"]`) as HTMLElement;
            const inRow = (name: string, testId: string) => rowOf(name).querySelector(`[data-testid="${testId}"]`);

            it('shows a lock in place of Edit and Delete, and still opens', () => {
                packagedFixture([federated]);

                expect(inRow('Acme storage', 'connection-row-locked')).not.toBeNull();
                expect(inRow('Acme storage', 'connection-row-managed')?.textContent).toContain('Managed by your storage provider');
                expect(inRow('Acme storage', 'connection-row-edit')).toBeNull();
                expect(inRow('Acme storage', 'connection-row-delete')).toBeNull();
                expect(inRow('Acme storage', 'connection-row-open')).not.toBeNull();

                dialog.open.mockClear();
                component.onEdit(federated);
                expect(dialog.open).not.toHaveBeenCalled();
            });

            it('leaves a stored-key connection, and one an older backend did not mark, exactly as before', () => {
                packagedFixture([storedKey, older]);

                for (const name of ['Mine', 'Old']) {
                    expect(inRow(name, 'connection-row-edit'), name).not.toBeNull();
                    expect(inRow(name, 'connection-row-delete'), name).not.toBeNull();
                    expect(inRow(name, 'connection-row-locked'), name).toBeNull();
                    expect(inRow(name, 'connection-row-managed'), name).toBeNull();
                }
            });

            it('says why when the backend refuses a delete a stale list still offered', () => {
                packagedFixture([older]);
                connService.deleteConnection.mockReturnValue(throwError(() => new HttpErrorResponse({
                    status: 403, error: { errorCode: 'FederatedConnectionLocked',
                                          fieldErrors: [{ field: 'connection', errorCode: 'FederatedConnectionLocked' }] },
                })));
                toasts.add.mockClear();

                component.onDelete(older);
                confirmation.confirm.mock.lastCall![0].accept!();

                expect(toasts.add).toHaveBeenCalledWith(expect.objectContaining({
                    severity: 'warn', summary: 'This connection can\'t be deleted',
                    detail: 'Your storage provider manages this connection, so it can\'t be changed or removed here.',
                }));
            });
        });

        describe('a Zoom connection', () => {

            const zoom = { connectionId: 'z1', connectionName: 'Team Zoom', connector: 'zoom', type: 'cloud',
                account: 'a@acme.io', grantKind: 'company', grantStatus: 'active',
                owned: true } as unknown as S3Connection;
            const row = (testId: string) => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);

            beforeEach(() => { flags['ZOOM'] = true; });

            it('offers Sign in again and Archive, and never the S3 edit form, a move or the wrench', () => {
                flags['MAINTENANCE'] = true;
                flags['GITHUB'] = true;
                packagedFixture([zoom]);

                expect(row('connection-row-recordings-signin')).not.toBeNull();
                expect(row('connection-row-recordings-archive')).not.toBeNull();
                expect(row('connection-row-github-signin')).toBeNull();
                expect(row('connection-row-edit')).toBeNull();
                expect(row('connection-row-promote')).toBeNull();
                expect(row('connection-row-maintenance')).toBeNull();
                expect(row('connection-row-share')).toBeNull();

                dialog.open.mockClear();
                component.onEdit(zoom);
                expect(dialog.open).not.toHaveBeenCalled();
            });

            it('offers nothing of its own while the flag is off', () => {
                flags['ZOOM'] = false;
                packagedFixture([zoom]);

                expect(row('connection-row-recordings-signin')).toBeNull();
                expect(row('connection-row-recordings-archive')).toBeNull();
            });

            it('tells the maintenance banner which connections are on the device, also when the account was not read', () => {
                const laptop = { connectionId: 'd1', connectionName: 'Laptop', type: 'local' } as S3Connection;
                packagedFixture([zoom, laptop]);
                expect(component.deviceConnectionIds).toEqual(['d1']);

                packagedFixture([laptop], true);
                expect(component.deviceConnectionIds).toEqual(['d1']);
            });

            it('stays listed, tagged and deletable when the server has switched Zoom off', () => {
                TestBed.inject(ServerConfigStateService).set(configServing({ zoom: { personal: false, company: false } }));
                packagedFixture([zoom]);

                expect(row('connection-row-turned-off')?.textContent).toContain('Turned off on this server');
                expect(row('connection-row-delete')).not.toBeNull();
                expect(row('connection-row-open')).toBeNull();
                expect(row('connection-row-recordings-signin')).toBeNull();
                expect(row('connection-row-recordings-archive')).toBeNull();
            });

            it('carries no tag where the server serves Zoom', () => {
                TestBed.inject(ServerConfigStateService).set(configServing({ zoom: { personal: true, company: false } }));
                packagedFixture([zoom]);

                expect(row('connection-row-turned-off')).toBeNull();
                expect(row('connection-row-open')).not.toBeNull();
            });

            it('signs the same connection in again, with the kind it was made with', () => {
                packagedFixture([zoom]);
                connService.listConnections.mockClear();

                component.onReauthorizeRecordings(zoom);
                recordingsCloses[recordingsCloses.length - 1].next(undefined);

                expect(recordingsConnectDialog.open).toHaveBeenCalledWith({ connector: 'zoom', connectionId: 'z1', connectionName: 'Team Zoom', grantKind: 'company' });
                expect(connService.listConnections).toHaveBeenCalled();
            });

            it('opens the archive with the listed connections', () => {
                packagedFixture([zoom, cloud]);

                component.onArchiveRecordings(zoom);

                expect(recordingsArchiveDialog.open).toHaveBeenCalledWith({ connection: zoom as any, connections: [zoom, cloud] });
            });

            it('opens the Zoom dialog for the Zoom tile, then the archive when asked', () => {
                packagedFixture([]);
                listed([zoom, cloud]);

                component.createNewConnection('connections_list', ConnectionTypeEnum.cloud);
                closes[closes.length - 1].next({ type: 'zoom', place: ConnectionTypeEnum.cloud });
                recordingsCloses[recordingsCloses.length - 1].next({ connection: zoom, archive: true });

                expect(recordingsConnectDialog.open).toHaveBeenCalledWith({ connector: 'zoom' });
                expect(recordingsArchiveDialog.open).toHaveBeenCalledWith({ connection: zoom as any, connections: [zoom, cloud] });
            });
        });

        it('says where a connection of your own reaches, and with which key', () => {
            packagedFixture([{ ...cloud, serviceEndpoint: 'https://s3.eu-west-1.amazonaws.com',
                    accessKey: 'AKIA123' } as S3Connection]);

            expect(texts('connection-row-meta')).toEqual(['https://s3.eu-west-1.amazonaws.com · AKIA123']);
        });

        it('says who shared a connection with you, and how much of it', () => {
            packagedFixture([shared]);

            expect(texts('connection-row-meta')).toEqual(['Shared by anna@acme.io · s3://media/marketing/']);
        });

        it('tags what a shared connection permits and dashes the rest', () => {
            packagedFixture([device, shared]);

            expect(texts('connection-row-access')).toEqual(['—', 'Read only']);
        });

        it('does not give the whole connection the access of its best folder', () => {
            packagedFixture([{ ...shared, permission: 'FULL', scopes: [
                        { shareId: 's1', bucket: 'media', keyPrefix: 'marketing/', permission: 'FULL' },
                        { shareId: 's2', bucket: 'media', keyPrefix: 'legal/', permission: 'READ' },
                    ] } as S3Connection]);

            expect(texts('connection-row-access')).toEqual(['Mixed']);
        });

        // The connection-level field is a maximum over the folders, so the folders are what
        // the row reads when they agree.
        it('names the level the folders agree on, not the one recorded above them', () => {
            packagedFixture([{ ...shared, permission: 'FULL', scopes: [
                        { shareId: 's1', bucket: 'media', keyPrefix: 'marketing/', permission: 'READ' },
                        { shareId: 's2', bucket: 'media', keyPrefix: 'legal/', permission: 'READ' },
                    ] } as S3Connection]);

            expect(texts('connection-row-access')).toEqual(['Read only']);
        });

        it('falls back to the recorded level when there are no folders to read', () => {
            packagedFixture([{ ...shared, permission: 'WRITE', scopes: undefined } as S3Connection]);

            expect(texts('connection-row-access')).toEqual(['Read and write']);
        });

        it('does not colour a mixed connection as if it were one level', () => {
            const mixed = { ...shared, permission: 'FULL', scopes: [
                    { shareId: 's1', bucket: 'media', keyPrefix: 'marketing/', permission: 'FULL' },
                    { shareId: 's2', bucket: 'media', keyPrefix: 'legal/', permission: 'WRITE' },
                ] } as S3Connection;

            expect(component.accessLabelSeverity(mixed)).not.toBe(component.severity('WRITE'));
        });

        // The tag is the only place the All tab discloses which folder grants what, and a
        // tooltip is reachable by neither keyboard nor screen reader.
        it('says which folder grants what without needing a hover', () => {
            packagedFixture([{ ...shared, permission: 'FULL', scopes: [
                        { shareId: 's1', bucket: 'media', keyPrefix: 'marketing/', permission: 'FULL' },
                        { shareId: 's2', bucket: 'media', keyPrefix: 'legal/', permission: 'READ' },
                    ] } as S3Connection]);

            const tag = fixture.nativeElement.querySelector('[data-testid="connection-row-access"]');
            expect(tag.getAttribute('aria-label'))
                .toBe('s3://media/marketing/ — Full · s3://media/legal/ — Read only');
        });

        it('offers no edit or delete on a connection that is not yours', () => {
            packagedFixture([shared]);

            expect(texts('connection-row-edit')).toEqual([]);
            expect(texts('connection-row-delete')).toEqual([]);
            expect(texts('connection-row-open').length).toBe(1);
        });

        // PrimeNG leaves a projected panel in the DOM, only hidden. Every row would then answer
        // to the same test id four times over, and the e2e suite reaches rows by exactly that id.
        it('has only the open tab in the page', () => {
            packagedFixture([device, cloud, shared]);

            expect(texts('connection-row').length).toBe(3);
        });

        it('gives each account tab the rows it is named for', () => {
            packagedFixture([device, cloud, shared]);

            component.activeTabIndex = 1;
            fixture.detectChanges();
            expect(texts('connection-row-name')).toEqual([device.connectionName]);

            component.activeTabIndex = 2;
            fixture.detectChanges();
            expect(texts('connection-row-name')).toEqual([cloud.connectionName]);
        });

        it('says why each account tab is empty in its own words', () => {
            packagedFixture([device]);

            component.activeTabIndex = 2;
            fixture.detectChanges();

            expect(texts('connections-tab-empty')).toEqual(['No connections on your account yet.']);
        });

        // "No connections yet" is true on a first run and false the moment the account holds one.
        it('does not tell a user with account connections that they have none', () => {
            packagedFixture([cloud]);

            component.activeTabIndex = 1;
            fixture.detectChanges();

            expect(texts('connections-tab-empty')).toEqual(['Nothing is stored on this device yet.']);
            expect(texts('connections-empty-state')).toEqual([]);
            expect(labels('empty-state-cta')).toEqual(['Add a connection on this device']);
        });

        it('still greets a user who has nothing at all', () => {
            packagedFixture([]);

            expect(texts('connections-empty-state').length).toBe(1);
            expect(labels('empty-state-cta')).toEqual(['Set up your first connection']);
        });

        // This PC needs nothing set up: it leads, and is never "no connections".
        it('opens on This PC for a user who has only This PC, in place of the empty state', () => {
            packagedFixture([thisPcConnection() as unknown as S3Connection]);

            expect(texts('this-pc-start').length).toBe(1);
            expect(texts('connections-empty-state')).toEqual([]);
            expect(texts('connections-tab-empty')).toEqual([]);
            expect(fixture.nativeElement.textContent).not.toContain('No connections yet');
            expect(texts('connection-row-name')).toEqual([]);
        });

        it('opens on This PC on the This device tab too', () => {
            packagedFixture([thisPcConnection() as unknown as S3Connection]);

            component.activeTabIndex = 1;
            fixture.detectChanges();

            expect(texts('this-pc-start').length).toBe(1);
            expect(texts('connections-tab-empty')).toEqual([]);
        });

        it('lists This PC among the rest once the user has a connection of their own', () => {
            packagedFixture([device, thisPcConnection() as unknown as S3Connection]);

            expect(texts('this-pc-start')).toEqual([]);
            expect(texts('connection-row-name')).toEqual([device.connectionName, 'This PC']);
        });

        const onTab = (index: number, state: AccountAccess, connections: S3Connection[] = [], accountFailed = false) => {
            accountAccess$.next(state);
            packagedFixture(connections, accountFailed);
            component.activeTabIndex = index;
            fixture.detectChanges();
        };

        const CLOUD = 2;
        const SHARED = 3;

        it('does not call an unreadable account empty', () => {
            onTab(CLOUD, 'ready', [device], true);

            expect(texts('connections-tab-empty')).toEqual([]);
            expect(texts('account-panel-lead')).toEqual([
                'Your account could not be reached just now. Connections on this device are not affected.'
            ]);
            expect(labels('account-panel-action')).toEqual(['Try again']);
        });

        it('still says something while the account is only half known', () => {
            onTab(CLOUD, 'waiting', [device], true);

            expect(texts('account-panel-lead').length).toBe(1);
        });

        // The account half is swallowed by the dispatcher, so an error out here is the
        // device store. Blaming the account would be exactly the wrong way round.
        it('blames the listing, not the account, when the listing itself fails', () => {
            onTab(CLOUD, 'ready');
            connService.listConnections.mockReturnValue(throwError(() => new Error('storage gone')));
            component.getConnections();
            fixture.detectChanges();

            expect(texts('account-panel-lead')).toEqual(['Your connections could not be loaded just now.']);
            expect(labels('account-panel-action')).toEqual(['Try again']);
        });

        // Try again hides the panel and puts the rows back. A second failure is a second
        // impression, or the funnel shows clicks that answered nothing.
        it('counts the panel again when a retry fails again', () => {
            onTab(CLOUD, 'ready');
            connService.listConnections.mockReturnValue(throwError(() => new Error('storage gone')));
            component.getConnections();
            fixture.detectChanges();

            expect(analytics.trackAccountPanelShown).toHaveBeenCalledTimes(1);

            expect(analytics.trackAccountPanelShown).toHaveBeenCalledWith('listing_failed');

            fixture.nativeElement.querySelector('[data-testid="account-panel-action"]').click();
            fixture.detectChanges();

            expect(vi.mocked(analytics.trackAccountPanelShown).mock.calls).toEqual([['listing_failed'], ['listing_failed']]);
        });

        it('counts an impression only for a panel the user is looking at', () => {
            onTab(0, 'signed-out');

            expect(analytics.trackAccountPanelShown).not.toHaveBeenCalled();

            component.activeTabIndex = CLOUD;
            fixture.detectChanges();

            expect(analytics.trackAccountPanelShown).toHaveBeenCalledTimes(1);

            expect(analytics.trackAccountPanelShown).toHaveBeenCalledWith('signed_out');

            fixture.nativeElement.querySelector('[data-testid="account-panel-action"]').click();

            expect(analytics.trackAccountPanelCtaClicked).toHaveBeenCalledWith('signed_out');
        });

        it('offers a way in when nobody is signed in', () => {
            onTab(CLOUD, 'signed-out');

            expect(texts('account-panel-lead'))
                .toEqual(['Connections saved to a Stream Vessel Cloud account appear here. Signing up is free.']);
            expect(labels('account-panel-action')).toEqual(['Sign up free']);
            expect(texts('connections-tab-empty')).toEqual([]);
        });

        it('names what the shared tab would hold, in its own words', () => {
            onTab(SHARED, 'signed-out');

            expect(texts('account-panel-lead'))
                .toEqual(['Connections other people have shared with you appear here once you sign in.']);
        });

        it('does not claim the account is empty before the answer arrives', () => {
            onTab(CLOUD, 'waiting');

            expect(texts('account-panel-lead')).toEqual([]);
            expect(texts('connections-tab-empty')).toEqual([]);
        });

        it('points a first-time user at the terms', () => {
            onTab(CLOUD, 'terms');

            expect(labels('account-panel-action')).toEqual(['Review the terms']);
        });

        it('does not blame the terms when the account could not be reached', () => {
            onTab(CLOUD, 'unavailable');

            expect(texts('account-panel-lead'))
                .toEqual(['Your account could not be reached just now. Connections on this device are not affected.']);
            expect(labels('account-panel-action')).toEqual(['Try again']);
        });

        it('offers a way out when the account could not be reached', fakeAsync(() => {
            onTab(CLOUD, 'unavailable');
            connService.listConnections.mockClear();

            expect(labels('account-panel-action')).toEqual(['Try again']);

            const order: string[] = [];
            auth.recheckAccountAccess.mockImplementation(() => order.push('ask again'));
            connService.listConnections.mockImplementation(() => { order.push('list'); return of(result([])); });

            fixture.nativeElement.querySelector('[data-testid="account-panel-action"]').click();
            tick();

            expect(order).toEqual(['ask again', 'list']);
        }));

        it('asks for the permission before trying again', fakeAsync(() => {
            onTab(CLOUD, 'unavailable');
            fixture.detectChanges();
            const order: string[] = [];
            originAccess.ensureOrigins.mockImplementation(() => { order.push('ask'); return Promise.resolve(true); });
            connService.listConnections.mockImplementation(() => { order.push('list'); return of(result([])); });

            fixture.nativeElement.querySelector('[data-testid="account-panel-action"]').click();
            tick();

            expect(order).toEqual(['ask', 'list']);
        }));

        it('does not try again when the permission is refused', fakeAsync(() => {
            onTab(CLOUD, 'unavailable');
            fixture.detectChanges();
            originAccess.ensureOrigins.mockResolvedValue(false);
            connService.listConnections.mockClear();

            fixture.nativeElement.querySelector('[data-testid="account-panel-action"]').click();
            tick();

            expect(connService.listConnections).not.toHaveBeenCalled();
        }));

        it('shows the list loading rather than a blank tab while the answer is coming', () => {
            onTab(CLOUD, 'waiting');
            component.showLoadingSpinner = true;
            fixture.detectChanges();

            expect(fixture.nativeElement.querySelectorAll('p-skeleton').length).toBeGreaterThan(0);
        });

        const ALL = 0;

        // All opens first. Saying "no connections yet" there while Cloud says they appear once you
        // sign in makes the screen contradict itself on the tab the user sees first.
        it('does not claim there is nothing when it could not read the account', () => {
            onTab(ALL, 'signed-out');

            expect(texts('connections-empty-state')).toEqual([]);
            expect(texts('all-account-note'))
                .toEqual(['Connections on a Stream Vessel Cloud account are listed here too. Signing up is free.']);
        });

        it('still greets a first run once the account has been read', () => {
            onTab(ALL, 'ready');

            expect(texts('connections-empty-state').length).toBe(1);
            expect(texts('all-account-note')).toEqual([]);
        });

        it('says what is missing from a list it could only half fill', () => {
            onTab(ALL, 'unavailable', [device]);

            expect(texts('connection-row-name')).toEqual([device.connectionName]);
            expect(texts('all-account-note'))
                .toEqual(['Your account could not be reached, so its connections are not listed.']);
        });

        it('names the terms as what is holding the account back', () => {
            onTab(ALL, 'terms');

            expect(texts('all-account-note'))
                .toEqual(['Accept the terms of service to see the connections on your account.']);
        });

        it('says the account is empty only once it has actually read it', () => {
            onTab(CLOUD, 'ready');

            expect(texts('connections-tab-empty')).toEqual(['No connections on your account yet.']);
            expect(texts('account-panel-lead')).toEqual([]);
        });

        it('lists the account connections it was given', () => {
            onTab(CLOUD, 'ready', [cloud]);

            expect(texts('connection-row-name')).toEqual([cloud.connectionName]);
            expect(texts('account-panel-lead')).toEqual([]);
        });

        it('sends the user to sign in by the door that remembers this page', () => {
            onTab(CLOUD, 'signed-out');

            fixture.nativeElement.querySelector('[data-testid="account-panel-action"]').click();

            expect(auth.login).toHaveBeenCalledWith('/s3-connections', 'account_panel');
        });

        it('sends a first-time user to their profile to accept', () => {
            onTab(CLOUD, 'terms');

            fixture.nativeElement.querySelector('[data-testid="account-panel-action"]').click();

            expect(router.navigate).toHaveBeenCalledWith(['/', 'my-profile']);
        });

        it('leaves the tabs that need no account alone', () => {
            onTab(1, 'signed-out', [device]);

            expect(texts('connection-row-name')).toEqual([device.connectionName]);
            expect(texts('account-panel-lead')).toEqual([]);
        });

        it('says why the shared tab is empty rather than showing an empty table', () => {
            packagedFixture([device]);
            component.activeTabIndex = 3;
            fixture.detectChanges();

            expect(texts('connections-tab-empty')).toEqual(['Nothing has been shared with you yet.']);
            expect(texts('connection-row')).toEqual([]);
        });
    });

    describe('asking which kind of connection to make', () => {

        beforeEach(() => {
            flags['DISABLE_LOGIN'] = false;
            accountAccess$.next('waiting');
        });

        const create = (source?: DialogSource, kind?: ConnectionTypeEnum) => component.createNewConnection(source, kind);
        const answer = (ready: boolean) => accountAccess$.next(ready ? 'ready' : 'signed-out');
        const pick = (place?: ConnectionTypeEnum) => closes[0].next(place && { type: 's3', place });

        const opened = () => vi.mocked(dialog.open).mock.calls.map(call => call[0]);

        it('asks first when both kinds are possible', () => {
            packaged(() => {
                create();
                answer(true);
            });

            expect(opened()).toEqual([AddConnectionComponent]);
        });

        it('opens the device form for the kind picked', () => {
            packaged(() => {
                create();
                answer(true);
                pick(ConnectionTypeEnum.local);
            });

            expect(opened()).toEqual([AddConnectionComponent, S3LocalConnectionComponent]);
        });

        it('opens the account form for the kind picked', () => {
            packaged(() => {
                create();
                answer(true);
                pick(ConnectionTypeEnum.cloud);
            });

            expect(opened()).toEqual([AddConnectionComponent, S3ConnectionComponent]);
        });

        // The answer takes a network round trip, during which the button looks untouched.
        // PrimeNG returns null for a second dialog of the same component, so the second
        // click used to throw rather than be ignored.
        it('asks once however many times the button is pressed while it waits', () => {
            packaged(() => {
                create();
                create();
                answer(true);
            });

            expect(opened()).toEqual([AddConnectionComponent]);
        });

        it('opens nothing when the question is dismissed', () => {
            packaged(() => {
                create();
                answer(true);
                pick(undefined);
            });

            expect(opened()).toEqual([AddConnectionComponent]);
            expect(analytics.trackConnectionDialogOpened).not.toHaveBeenCalled();
        });

        // The device tab's own button is on screen in exactly the state that opens this wait,
        // and a form opened from it would collide with the one the answer is about to open.
        it('ignores the button beside it while it is still waiting', () => {
            packaged(() => {
                create();
                create('device_tab', ConnectionTypeEnum.local);
                answer(true);
                pick(ConnectionTypeEnum.local);
            });

            expect(opened()).toEqual([AddConnectionComponent, S3LocalConnectionComponent]);
        });

        // A guard that is never cleared disables the button for the life of the screen.
        it('asks again after the last question was answered', () => {
            packaged(() => {
                create();
                answer(true);
                pick(undefined);

                create();
                answer(true);
            });

            expect(opened()).toEqual([AddConnectionComponent, AddConnectionComponent]);
        });

        it('recovers when the dialog is refused for still closing', () => {
            packaged(() => {
                create();
                answer(true);
                pick(undefined);

                dialog.open.mockReturnValue(null as any);
                create();
                answer(true);

                dialog.open.mockImplementation(() => undefined);
                create();
                answer(true);
            });

            expect(opened()).toEqual([
                AddConnectionComponent, AddConnectionComponent, AddConnectionComponent
            ]);
        });

        it('does not stack a second chooser on top of the one already up', () => {
            packaged(() => {
                create();
                answer(true);

                create();
            });

            expect(opened()).toEqual([AddConnectionComponent]);
        });

        it('hands the picker the account state to follow', () => {
            packaged(() => create());

            expect((vi.mocked(dialog.open).mock.lastCall[1]!.data as any).accountAccess$).toBe(accountAccess$);
        });

        it('asks for the missing permission when the account could not be read', () => {
            packaged(() => {
                create();
                closes[0].next('unavailable');
            });

            expect(originAccess.ensureOrigins).toHaveBeenCalled();
            expect(auth.login).not.toHaveBeenCalled();
        });

        it('asks again once the account has been repaired, rather than dropping what was asked for', async () => {
            const wasTarget = environment.target;
            (environment as any).target = 'extension';
            try {
                create();
                closes[0].next('unavailable');
                await vi.mocked(originAccess.ensureOrigins).mock.results.at(-1)!.value;
                await Promise.resolve();

                expect(opened()).toEqual([AddConnectionComponent, AddConnectionComponent]);
            }
            finally {
                (environment as any).target = wasTarget;
            }
        });

        // A permission already held makes Reconnect reopen the picker within milliseconds,
        // while the old one is still in PrimeNG's map; without this the open returns null.
        it('may open while the last picker is still closing', () => {
            packaged(() => create());

            expect(vi.mocked(dialog.open).mock.lastCall[1]!.duplicate).toBe(true);
        });

        it('signs in when the account is picked before there is one', () => {
            packaged(() => {
                create();
                answer(false);
                closes[0].next('sign-in');
            });

            expect(auth.login).toHaveBeenCalledWith('/s3-connections', 'connection_kind_chooser');
            expect(opened()).toEqual([AddConnectionComponent]);
        });

        it('opens the picker at once, while the account is still being read', () => {
            packaged(() => create());

            expect(opened()).toEqual([AddConnectionComponent]);
        });

        it('sends someone who has not accepted the terms to do that', () => {
            packaged(() => {
                create();
                closes[0].next('terms');
            });

            expect(router.navigate).toHaveBeenCalledWith(['/', 'my-profile']);
        });

        // The web app saves only to the account, so there is nothing to wait for.
        it('opens the picker at once on the web, offering the account alone', () => {
            create();

            expect(opened()).toEqual([AddConnectionComponent]);
            expect((vi.mocked(dialog.open).mock.lastCall[1]!.data as any).appPlaces).toEqual([ConnectionTypeEnum.cloud]);
            pick(ConnectionTypeEnum.cloud);
            expect(opened()).toEqual([AddConnectionComponent, S3ConnectionComponent]);
        });

        it('offers the device alone on an app with no account', () => {
            const wasTarget = environment.target;
            (environment as any).target = 'desktop';
            try {
                create();

                expect((vi.mocked(dialog.open).mock.lastCall[1]!.data as any).appPlaces).toEqual([ConnectionTypeEnum.local]);
            }
            finally {
                (environment as any).target = wasTarget;
            }
        });

        // So WebDAV can be added from the device tab too.
        it('limits the picker to the place the button already named', () => {
            packaged(() => create('device_tab', ConnectionTypeEnum.local));

            expect(opened()).toEqual([AddConnectionComponent]);
            expect((vi.mocked(dialog.open).mock.lastCall[1]!.data as any).appPlaces).toEqual([ConnectionTypeEnum.local]);
        });

        it('opens the WebDAV form for the WebDAV tile, and says which type it opened', () => {
            packaged(() => {
                create('welcome');
                answer(true);
                closes[0].next({ type: 'webdav', place: ConnectionTypeEnum.local });
            });

            expect(opened()).toEqual([AddConnectionComponent, WebDavConnectionComponent]);
            expect(analytics.trackConnectionDialogOpened).toHaveBeenCalledTimes(1);
            expect(analytics.trackConnectionDialogOpened).toHaveBeenCalledWith('welcome', 'webdav');
        });

        it('says which type it opened for GitHub too', () => {
            packaged(() => {
                create('connections_list');
                closes[0].next({ type: 'github', place: ConnectionTypeEnum.local });
            });

            expect(analytics.trackConnectionDialogOpened).toHaveBeenCalledTimes(1);

            expect(analytics.trackConnectionDialogOpened).toHaveBeenCalledWith('connections_list', 'github');
        });

        it('reports the picker once, even when it is dismissed', () => {
            packaged(() => {
                create('device_tab', ConnectionTypeEnum.local);
                closes[0].next(undefined);
            });

            expect(analytics.trackConnectionPickerOpened).toHaveBeenCalledTimes(1);

            expect(analytics.trackConnectionPickerOpened).toHaveBeenCalledWith('device_tab');
            expect(analytics.trackConnectionDialogOpened).not.toHaveBeenCalled();
        });
    });

    describe('the four kinds of connection', () => {

        it('sends each row to the tab for where it lives', () => {
            listing([device, cloud, shared]);

            expect(component.deviceConnections).toEqual([device]);
            expect(component.cloudConnections).toEqual([cloud]);
            expect(component.sharedConnections).toEqual([shared]);
        });

        it('shows every row under All', () => {
            listing([device, cloud, shared]);

            expect(component.allConnections).toEqual([device, cloud, shared]);
        });

        it('keeps a row with no kind on the device, not out of sight', () => {
            listing([legacy]);

            expect(component.deviceConnections).toEqual([legacy]);
            expect(component.allConnections).toEqual([legacy]);
            expect(component.cloudConnections).toEqual([]);
        });
    });

    it('counts the people a connection is shared with, not the grants', () => {
        shares.list.mockReturnValue(of([
            grant({ shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io' }),
            grant({ shareId: 's2', connectionId: 'c1', recipientEmail: 'bob@acme.io', bucket: 'media' }),
            // The server upserts on the lower-cased address, so this is still bob.
            grant({ shareId: 's2b', connectionId: 'c1', recipientEmail: 'Bob@Acme.io', bucket: 'logs' }),
            grant({ shareId: 's3', connectionId: 'c1', recipientEmail: 'carol@acme.io' }),
            grant({ shareId: 's4', connectionId: 'c2', recipientEmail: 'dave@acme.io' }),
        ]));
        component.ngOnInit();

        expect(component.recipientsOf('c1')).toEqual(['bob@acme.io', 'carol@acme.io']);
        expect(component.recipientsOf('c2')).toEqual(['dave@acme.io']);
        expect(component.recipientsOf('never-shared')).toEqual([]);
    });

    it('keeps the counts it already has when a refresh fails', () => {
        listed([owned]);
        shares.list.mockReturnValue(of([grant({ shareId: 's1', connectionId: 'c1' })]));
        component.ngOnInit();
        expect(component.recipientsOf('c1')).toEqual(['bob@acme.io']);

        shares.list.mockReturnValue(throwError(() => ({ status: 500 })));
        component.onShare(owned);

        // Blanking would make a shared connection look like one nobody can see, and the rows
        // must survive either way -- the counts are a decoration on them.
        expect(component.recipientsOf('c1')).toEqual(['bob@acme.io']);
        expect(component.s3Connections).toEqual([owned]);
    });

    it('ignores a count response that a newer one has already overtaken', () => {
        const slow = new Subject<ConnectionShare[]>();
        shares.list.mockReturnValue(slow);
        component.ngOnInit();

        shares.list.mockReturnValue(of([grant({ shareId: 'new', connectionId: 'c1',
                recipientEmail: 'carol@acme.io' })]));
        component.onShare(owned);

        slow.next([grant({ shareId: 'old', connectionId: 'c1', recipientEmail: 'bob@acme.io' })]);
        slow.complete();

        // The first request is retried for ~30s, so it can answer long after the second.
        expect(component.recipientsOf('c1')).toEqual(['carol@acme.io']);
    });

    it('recounts after the Share dialog closes', () => {
        shares.list.mockReturnValue(of([grant({ shareId: 's1', connectionId: 'c1' })]));

        component.onShare(owned);

        expect(shares.list).toHaveBeenCalled();
        expect(component.recipientsOf('c1')).toEqual(['bob@acme.io']);
    });

    // A path segment would land on the other explorer route entry, rebuilding the
    // shell and running its guard again.
    it('opens a connection through the explorer query param', () => {
        component.onOpen(owned);

        expect(router.navigate).toHaveBeenCalledWith(['s3-explorer'], { queryParams: { open: 'c1' } });
    });

    it('reports the picker and then the S3 form, with where they were opened from', () => {
        component.createNewConnection('empty_state');
        closes[0].next({ type: 's3', place: ConnectionTypeEnum.cloud });
        expect(analytics.trackConnectionPickerOpened).toHaveBeenCalledWith('empty_state');
        expect(analytics.trackConnectionDialogOpened).toHaveBeenCalledTimes(1);
        expect(analytics.trackConnectionDialogOpened).toHaveBeenCalledWith('empty_state', 's3');
    });

    describe('a provider tile on the welcome page', () => {
        const opened = () => vi.mocked(dialog.open).mock.calls.map(call => call[0]);
        const dataOf = (index: number) => (vi.mocked(dialog.open).mock.calls[index][1] as any).data;

        const arriveWith = (params: Record<string, string>) => {
            const route = TestBed.inject(ActivatedRoute);
            (route.snapshot.queryParamMap as any).get = (key: string) => params[key] ?? null;
            component.ngOnInit();
        };

        it('opens the S3 form on that provider, with nothing left to ask', () => {
            component.createNewConnection('welcome', undefined, 'minio');

            expect(opened()).toEqual([S3ConnectionComponent]);
            expect(dataOf(0).provider).toBe('minio');
            expect(analytics.trackConnectionPickerOpened).not.toHaveBeenCalled();
            expect(analytics.trackConnectionDialogOpened).toHaveBeenCalledTimes(1);
            expect(analytics.trackConnectionDialogOpened).toHaveBeenCalledWith('welcome', 's3');
        });

        it('takes the provider from the link the welcome page opened', () => {
            arriveWith({ openDialog: 'true', provider: 'r2' });

            expect(opened()).toEqual([S3ConnectionComponent]);
            expect(dataOf(0).provider).toBe('r2');
            expect(router.navigate).toHaveBeenCalledWith([], { queryParams: {}, replaceUrl: true });
        });

        it('opens the WebDAV dialog straight away, on the server picked', () => {
            flags['WEBDAV'] = true;
            packaged(() => arriveWith({ openDialog: 'true', connector: 'webdav', provider: 'nextcloud' }));

            expect(opened()).toEqual([WebDavConnectionComponent]);
            expect(dataOf(0).provider).toBe('nextcloud');
            expect(analytics.trackConnectionPickerOpened).not.toHaveBeenCalled();
            expect(analytics.trackConnectionDialogOpened).toHaveBeenCalledTimes(1);
            expect(analytics.trackConnectionDialogOpened).toHaveBeenCalledWith('welcome', 'webdav');
        });

        it('opens the WebDAV dialog on no server for one this build does not know', () => {
            flags['WEBDAV'] = true;
            packaged(() => arriveWith({ openDialog: 'true', connector: 'webdav', provider: 'nonsense' }));

            expect(opened()).toEqual([WebDavConnectionComponent]);
            expect(dataOf(0).provider).toBeUndefined();
        });

        it('asks as before where this build cannot save a WebDAV connection', () => {
            flags['WEBDAV'] = false;
            packaged(() => arriveWith({ openDialog: 'true', connector: 'webdav' }));

            expect(opened()).toEqual([AddConnectionComponent]);
        });

        it('asks as before for a provider this build does not know', () => {
            arriveWith({ openDialog: 'true', provider: 'nonsense' });

            expect(opened()).toEqual([AddConnectionComponent]);
        });

        it('opens the picker the desktop menu asked for, from another page or on this one', () => {
            arriveWith({ openDialog: 'true', source: NEW_CONNECTION_FROM_MENU });
            expect(opened()).toEqual([AddConnectionComponent]);
            expect(analytics.trackConnectionPickerOpened).toHaveBeenCalledWith('app_menu');
            expect(router.navigate).toHaveBeenCalledWith([], { queryParams: {}, replaceUrl: true });

            closes[0].next(undefined);
            TestBed.inject(NewConnectionRequests).ask();
            expect(opened()).toEqual([AddConnectionComponent, AddConnectionComponent]);
            expect(vi.mocked(analytics.trackConnectionPickerOpened).mock.calls.map(c => c[0])).toEqual(['app_menu', 'app_menu']);
        });

        it('opens on the shared connections from the invitation email, and erases the link', () => {
            arriveWith({ tab: 'shared' });

            expect(component.activeTabIndex).toBe(component.showAllTabs ? 3 : 1);
            expect(router.navigate).toHaveBeenCalledWith([], { queryParams: {}, replaceUrl: true });
            expect(opened()).toEqual([]);
        });

        it('keeps the first tab for any other tab value', () => {
            arriveWith({ tab: 'nonsense' });

            expect(component.activeTabIndex).toBe(0);
        });

        it('asks the place first where there are two, then opens that form on the provider', () => {
            flags['DISABLE_LOGIN'] = false;
            packaged(() => {
                component.createNewConnection('welcome', undefined, 'wasabi');
                accountAccess$.next('ready');
                closes[0].next({ type: 's3', place: ConnectionTypeEnum.local });
            });

            expect(opened()).toEqual([AddConnectionComponent, S3LocalConnectionComponent]);
            expect(dataOf(0).type).toBe('s3');
            expect(dataOf(1).provider).toBe('wasabi');
        });

        it('keeps the provider through reaching an account it could not read', async () => {
            flags['DISABLE_LOGIN'] = false;
            const original = environment.target;
            (environment as any).target = 'extension';
            try {
                component.createNewConnection('welcome', undefined, 'r2');
                accountAccess$.next('ready');
                closes[0].next('unavailable');
                await vi.mocked(originAccess.ensureOrigins).mock.results.at(-1)!.value;
                await Promise.resolve();
            }
            finally {
                (environment as any).target = original;
            }

            expect(opened()).toEqual([AddConnectionComponent, AddConnectionComponent]);
            expect(dataOf(1).type).toBe('s3');
        });
    });

    it('clears loading spinner and leaves connections empty after getConnections resolves with []', () => {
        component.ngOnInit();
        expect(component.s3Connections.length).toBe(0);
        expect(component.showLoadingSpinner).toBe(false);
    });

    it('splits the response into owned and shared', () => {
        listed([owned, shared]);
        component.getConnections();
        expect(component.ownedConnections.map(c => c.connectionId)).toEqual(['c1']);
        expect(component.sharedConnections.map(c => c.connectionId)).toEqual(['c2']);
    });

    it('hides the tab bar entirely when nothing was shared with you', () => {
        listed([owned]);
        component.getConnections();
        expect(component.showTabs).toBe(false);
    });

    it('shows the tab bar as soon as one share arrives', () => {
        listed([owned, shared]);
        component.getConnections();
        expect(component.showTabs).toBe(true);
    });

    it('opens on the shared tab when the user owns nothing', () => {
        listed([shared]);
        component.getConnections();
        expect(component.activeTabIndex).toBe(1);
    });

    it('opens on its own tab when the user owns something', () => {
        listed([owned, shared]);
        component.getConnections();
        expect(component.activeTabIndex).toBe(0);
    });

    it('asks for shared connections', () => {
        component.getConnections();
        expect(connService.listConnections).toHaveBeenCalledWith(true);
    });

    it('names a multi-scope share by count rather than a single path', () => {
        expect(component.scopeLabel({ ...shared, scopes: [
                { shareId: 's1', bucket: 'media', keyPrefix: 'a/', permission: 'READ' },
                { shareId: 's2', bucket: 'media', keyPrefix: 'b/', permission: 'READ' },
            ] } as any)).toBe('2 folders');
    });

    it('names a single-scope share by its path', () => {
        expect(component.scopeLabel(shared as any)).toBe('s3://media/marketing/');
    });

    it('opens the Share dialog on an owned connection, Where left to the dialog', () => {
        component.onShare(owned as any);
        expect(shareDialog.openForConnection).toHaveBeenCalledWith({ connectionId: 'c1', connectionName: 'Mine', owned: true });
    });

    describe('per-scope access badges', () => {
        const withScopes = (scopes: any[]) => ({ ...shared, scopes } as S3Connection);

        it('treats a connection whose scopes all hold one level as uniform', () => {
            const c = withScopes([
                { shareId: 's1', bucket: 'media', keyPrefix: 'a/', permission: 'READ' },
                { shareId: 's2', bucket: 'media', keyPrefix: 'b/', permission: 'READ' },
            ]);
            expect(component.mixedScopeLevels(c)).toBe(false);
        });

        it('treats differing levels as mixed', () => {
            const c = withScopes([
                { shareId: 's1', bucket: 'media', keyPrefix: 'designs/', permission: 'FULL' },
                { shareId: 's2', bucket: 'media', keyPrefix: 'invoices/', permission: 'READ' },
            ]);
            expect(component.mixedScopeLevels(c)).toBe(true);
        });

        it('calls a connection upload only when every place on it is', () => {
            expect(component.uploadOnly(withScopes([
                { shareId: 's1', bucket: 'media', keyPrefix: 'drop/', permission: 'WRITE_ONLY' },
            ]))).toBe(true);
            expect(component.uploadOnly(withScopes([
                { shareId: 's1', bucket: 'media', keyPrefix: 'drop/', permission: 'WRITE_ONLY' },
                { shareId: 's2', bucket: 'media', keyPrefix: 'docs/', permission: 'READ' },
            ]))).toBe(false);
            expect(component.uploadOnly(shared)).toBe(false);
        });

        it('is not mixed with a single scope or none at all', () => {
            expect(component.mixedScopeLevels(withScopes([
                { shareId: 's1', bucket: 'media', keyPrefix: 'a/', permission: 'READ' }
            ]))).toBe(false);
            expect(component.mixedScopeLevels(withScopes([]))).toBe(false);
            expect(component.mixedScopeLevels({ ...shared, scopes: undefined } as S3Connection)).toBe(false);
        });

        it('pairs each scope path with its own level', () => {
            const c = withScopes([
                { shareId: 's1', bucket: 'media', keyPrefix: 'designs/', permission: 'FULL' },
                { shareId: 's2', bucket: 'media', keyPrefix: '', permission: 'READ' },
            ]);
            expect(component.scopeBadges(c)).toEqual([
                { path: 's3://media/designs/', permission: 'FULL' },
                { path: 's3://media', permission: 'READ' },
            ]);
        });

        it('caps the badge list and reports the remainder', () => {
            const c = withScopes([
                { shareId: 's1', bucket: 'm', keyPrefix: 'a/', permission: 'FULL' },
                { shareId: 's2', bucket: 'm', keyPrefix: 'b/', permission: 'READ' },
                { shareId: 's3', bucket: 'm', keyPrefix: 'c/', permission: 'READ' },
                { shareId: 's4', bucket: 'm', keyPrefix: 'd/', permission: 'READ' },
                { shareId: 's5', bucket: 'm', keyPrefix: 'e/', permission: 'READ' },
            ]);
            expect(component.scopeBadges(c).length).toBe(3);
            expect(component.scopeOverflow(c)).toBe(2);
        });

        it('reports no overflow when every scope fits', () => {
            const c = withScopes([
                { shareId: 's1', bucket: 'm', keyPrefix: 'a/', permission: 'FULL' },
                { shareId: 's2', bucket: 'm', keyPrefix: 'b/', permission: 'READ' },
            ]);
            expect(component.scopeOverflow(c)).toBe(0);
        });

        it('names the level beside every path in the tooltip', () => {
            const c = withScopes([
                { shareId: 's1', bucket: 'media', keyPrefix: 'designs/', permission: 'FULL' },
                { shareId: 's2', bucket: 'media', keyPrefix: 'invoices/', permission: 'READ' },
            ]);
            // A tooltip wraps as normal text, so a newline would run the folders together.
            expect(component.scopeTooltip(c))
                .toBe('s3://media/designs/ — Full · s3://media/invoices/ — Read only');
        });

        // ngOnInit fires on the first detectChanges() and calls getConnections(), which
        // overwrites sharedConnections from the mocked service response -- so the fixture
        // data has to go through connService, not a direct property set before that call.
        it('renders one tag for a uniform connection and badges for a mixed one', () => {
            listed([
                { ...shared, connectionId: 'u1', scopes: [
                        { shareId: 's1', bucket: 'm', keyPrefix: 'a/', permission: 'READ' },
                        { shareId: 's2', bucket: 'm', keyPrefix: 'b/', permission: 'READ' },
                    ] } as S3Connection,
            ]);
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelectorAll('[data-testid="shared-connection-access"]').length).toBe(1);
            expect(fixture.nativeElement.querySelectorAll('[data-testid="shared-connection-scope-badge"]').length).toBe(0);

            listed([
                { ...shared, connectionId: 'm1', scopes: [
                        { shareId: 's1', bucket: 'm', keyPrefix: 'a/', permission: 'FULL' },
                        { shareId: 's2', bucket: 'm', keyPrefix: 'b/', permission: 'READ' },
                    ] } as S3Connection,
            ]);
            component.getConnections();
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelectorAll('[data-testid="shared-connection-access"]').length).toBe(0);
            const badges = fixture.nativeElement.querySelectorAll('[data-testid="shared-connection-scope-badge"]');
            expect([...badges].map((e: any) => e.textContent.trim())).toEqual(['Full', 'Read only']);
            expect(fixture.nativeElement.querySelector('[data-testid="shared-connection-scope-more"]')).toBeNull();
        });

        it('shows the overflow marker past the cap', () => {
            listed([
                { ...shared, connectionId: 'o1', scopes: [
                        { shareId: 's1', bucket: 'm', keyPrefix: 'a/', permission: 'FULL' },
                        { shareId: 's2', bucket: 'm', keyPrefix: 'b/', permission: 'READ' },
                        { shareId: 's3', bucket: 'm', keyPrefix: 'c/', permission: 'READ' },
                        { shareId: 's4', bucket: 'm', keyPrefix: 'd/', permission: 'READ' },
                    ] } as S3Connection,
            ]);
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelectorAll('[data-testid="shared-connection-scope-badge"]').length).toBe(3);
            expect(fixture.nativeElement.querySelector('[data-testid="shared-connection-scope-more"]').textContent.trim())
                .toBe('+1 more');
        });
    });


    describe('moving a connection into the account', () => {

        const readyPackaged = (run: () => void) => {
            flags['DISABLE_LOGIN'] = false;
            accountAccess$.next('ready');
            packaged(() => {
                component.ngOnInit();
                run();
            });
        };

        it('is offered for a connection on this device', () => {
            readyPackaged(() => expect(component.canPromote(device)).toBe(true));
        });

        it('is not offered for one already in the account, nor one someone else owns', () => {
            readyPackaged(() => {
                expect(component.canPromote(cloud)).toBe(false);
                expect(component.canPromote(shared)).toBe(false);
            });
        });

        it('is withheld until the account is known to be reachable', () => {
            flags['DISABLE_LOGIN'] = false;
            accountAccess$.next('unavailable');
            packaged(() => {
                component.ngOnInit();
                expect(component.canPromote(device)).toBe(false);
            });
        });

        it('says what stands in the way instead of asking to move', () => {
            component.onPromote({ ...device, bucketList: 'a,b' } as S3Connection);

            expect(confirmations.length).toBe(0);
            expect(promote.promote).not.toHaveBeenCalled();
            expect(vi.mocked(messages.showWarn).mock.lastCall[0]).toContain('a saved bucket list');
        });

        it('asks before moving, and moves only on yes', () => {
            component.onPromote(device);

            expect(promote.promote).not.toHaveBeenCalled();
            expect(confirmations[0].message).toContain('On this laptop');
            confirmations[0].accept();

            expect(promote.promote).toHaveBeenCalledWith(device);
        });

        // The in-memory block on a second move is gone after a reload, so the dialog is what
        // stops a half-move being repeated into a duplicate.
        it('warns when the account already holds a connection of that name', () => {
            component.cloudConnections = [{ ...device, connectionId: 'k9',
                    type: ConnectionTypeEnum.cloud } as S3Connection];

            component.onPromote(device);

            expect(confirmations[0].message).toContain('already');
        });

        it('says nothing about a duplicate when the account holds no such name', () => {
            component.cloudConnections = [];

            component.onPromote(device);

            expect(confirmations[0].message).not.toContain('already');
        });

        // The move rewrites bucket policies, so the dialog is where the user agrees to it.
        it('says the buckets will be given upload rules before asking', () => {
            component.onPromote(device);

            expect(confirmations[0].message).toContain('upload');
        });

        it('passes on what a bucket said when it refused its rule', () => {
            promote.promote.mockReturnValue(of({
                connection: {} as S3Connection,
                corsOutcomes: [{ bucket: 'photos', status: 'FAILED', error: 'AccessDenied' }],
            }));

            component.onPromote(device);
            confirmations[0].accept();

            expect(vi.mocked(toasts.add).mock.lastCall[0].summary).toContain('photos');
        });

        it('re-reads the list once the move is done', () => {
            connService.listConnections.mockClear();
            component.onPromote(device);
            confirmations[0].accept();

            expect(messages.showSuccess).toHaveBeenCalled();
            expect(connService.listConnections).toHaveBeenCalled();
        });

        it('reports a move that failed, and lets the row be tried again', () => {
            promote.promote.mockReturnValue(throwError(() => new UnsupportedForAccountError(['assume-role'])));

            component.onPromote(device);
            confirmations[0].accept();

            expect(messages.showError).toHaveBeenCalled();
            expect(messages.showSuccess).not.toHaveBeenCalled();
            expect(component.isPromoting(device)).toBe(false);
        });

        it('says the account copy exists when only the device copy could not be removed', () => {
            promote.promote.mockReturnValue(throwError(() => new AccountCopyLeftBehindError(new Error('x'))));

            component.onPromote(device);
            confirmations[0].accept();

            expect(messages.showError).not.toHaveBeenCalled();
            expect(vi.mocked(messages.showWarn).mock.lastCall[0]).toContain('account');
        });

        // Clicking again would make a second account copy and orphan the first. Deleting the
        // copy left behind is what the warning asks for, so that stays available.
        it('does not offer the move again after a half-move, but still lets the copy be deleted', () => {
            promote.promote.mockReturnValue(throwError(() => new AccountCopyLeftBehindError(new Error('x'))));

            component.onPromote(device);
            confirmations[0].accept();

            expect(component.moveBlocked(device)).toBe(true);
            expect(component.isPromoting(device)).toBe(false);
        });

        it('holds the whole row while the move is still running', () => {
            promote.promote.mockReturnValue(new Subject<never>() as any);

            component.onPromote(device);
            confirmations[0].accept();

            expect(component.isPromoting(device)).toBe(true);
            expect(component.moveBlocked(device)).toBe(true);
        });

        it('keeps a second row spinning while the first one finishes', () => {
            const other = { ...device, connectionId: 'd2', connectionName: 'Also here' } as S3Connection;
            const firstDone = new Subject<S3Connection>();
            promote.promote.mockReturnValueOnce(firstDone as any).mockReturnValueOnce(new Subject<S3Connection>() as any);

            component.onPromote(device);
            confirmations[0].accept();
            component.onPromote(other);
            confirmations[1].accept();
            firstDone.next({} as S3Connection);
            firstDone.complete();

            expect(component.isPromoting(device)).toBe(false);
            expect(component.isPromoting(other)).toBe(true);
        });

        it('explains that the server could not reach the storage', () => {
            promote.promote.mockReturnValue(throwError(() => new UnreachableFromAccountError(new Error('x'))));

            component.onPromote(device);
            confirmations[0].accept();

            expect(messages.showError).not.toHaveBeenCalled();
            expect(vi.mocked(messages.showWarn).mock.lastCall[0]).toContain('reach');
            expect(component.isPromoting(device)).toBe(false);
        });

        it('leaves the button dead for a connection that cannot move', () => {
            expect(component.moveBlocked(device)).toBe(false);
            expect(component.moveBlocked({ ...device, bucketList: 'a,b' } as S3Connection)).toBe(true);
            expect(component.moveBlocked({ ...device, assumeRole: true, roleArn: 'arn:aws:iam::1:role/r' } as S3Connection)).toBe(false);
        });

        it('tells the row why a connection cannot move, rather than only saying Move', () => {
            expect(component.promoteTooltip(device)).toBe('Move to your account');
            expect(component.promoteTooltip({ ...device, bucketList: 'a,b' } as S3Connection))
                .toContain('a saved bucket list');
        });
    });


    // Nothing writes one of these yet — the connect dialog does. Until then these are the
    // only thing holding the row's narrowing in place.
    describe('a row from a connector with no keys', () => {
        const github = {
            connectionId: 'g1', connectionName: 'My repos', connector: 'github',
            account: 'octocat', type: ConnectionTypeEnum.local, owned: true,
        } as Connection;

        it('shows what it connects to and who is signed in', () => {
            expect(component.endpointOf(github)).toBe('github.com');
            expect(component.accountOf(github)).toBe('octocat');
        });

        // A WebDAV row's endpoint is per connection, so it cannot join CONNECTS_TO, and
        // its account field is `username` rather than the `account` Drive and GitHub use.
        const webdav = {
            connectionId: 'w1', connectionName: 'Home NAS', connector: 'webdav',
            baseUrl: 'https://dav.example.com/share', username: 'alice', provider: 'generic',
            type: ConnectionTypeEnum.local, owned: true,
        } as Connection;

        it('shows a WebDAV row by its host and username', () => {
            expect(component.endpointOf(webdav)).toBe('dav.example.com');
            expect(component.accountOf(webdav)).toBe('alice');
        });

        it('keeps a non-default port in the host, because Synology uses 5006', () => {
            expect(component.endpointOf({ ...webdav, baseUrl: 'https://nas.example.com:5006/' } as Connection))
                .toBe('nas.example.com:5006');
        });

        it('shows nothing rather than throwing when the stored URL is unparseable', () => {
            expect(component.endpointOf({ ...webdav, baseUrl: 'not a url' } as Connection)).toBe('');
        });

        // Edit opens the S3 form, and saving it rewrites the record into an S3 shape —
        // dropping the connector and the account with it.
        // Moving means creating the same S3 record on the server, which this is not.
        it('cannot be moved into the account', () => {
            flags['DISABLE_LOGIN'] = false;
            accountAccess$.next('ready');
            packaged(() => {
                component.ngOnInit();
                expect(component.canPromote(github)).toBe(false);
            });
        });

        it('offers no Edit', () => {
            expect(component.canEdit(github)).toBe(false);
            expect(component.canEdit(owned)).toBe(true);
        });

        // The export file is read back as S3 alone, so a record it cannot rebuild must
        // not go into it.
        it('is left out of the export', async () => {
            component.s3Connections = [{ ...owned, type: ConnectionTypeEnum.local } as S3Connection, github];
            let written: Blob;
            vi.spyOn(window.URL, 'createObjectURL').mockImplementation((blob: Blob) => {
                written = blob;
                return 'blob:stub';
            });
            vi.spyOn(window.URL, 'revokeObjectURL').mockImplementation(() => undefined);

            packaged(() => component.exportConnections());

            const exported = JSON.parse(await written.text()) as Connection[];
            expect(exported.map(c => c.connectionId)).toEqual(['c1']);
        });
    });

    describe('the first screen with This PC', () => {
        let originalTarget: string;

        beforeEach(() => {
            originalTarget = environment.target;
            (environment as any).target = 'desktop';
            flags['DISABLE_LOGIN'] = true;
        });
        afterEach(() => (environment as any).target = originalTarget);

        const render = (connections: S3Connection[]) => {
            listed(connections);
            fixture = TestBed.createComponent(S3ConnectionsComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();
        };
        const el = (testId: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
        const thisPc = () => thisPcConnection() as unknown as S3Connection;

        it('leads with This PC, beside adding and importing, and lists no lone row', () => {
            render([thisPc()]);

            expect(el('this-pc-start')).not.toBeNull();
            expect(el('this-pc-start')!.textContent).toContain('Browse this PC');
            expect(el('this-pc-start-open')!.getAttribute('label')).toBe('Open This PC');
            expect(el('this-pc-start')!.textContent).toContain('Connect cloud storage');
            expect(el('this-pc-start-add')!.getAttribute('label')).toBe('Add connection');
            expect(el('this-pc-start')!.textContent).toContain('Already use it elsewhere?');
            expect(el('this-pc-start-import')!.querySelector('input[type="file"]')).not.toBeNull();
            expect(el('connections-empty-state')).toBeNull();
            expect(fixture.nativeElement.textContent).not.toContain('No connections yet');
            expect(el('connection-row')).toBeNull();
        });

        it('opens This PC from its card on its starting view, its folders and drives', () => {
            render([thisPc()]);

            el('this-pc-start-open')!.click();

            expect(router.navigate).toHaveBeenCalledWith(['this-pc']);
        });

        it('opens the Add connection picker from its card', () => {
            render([thisPc()]);

            el('this-pc-start-add')!.click();

            expect(dialog.open).toHaveBeenCalled();
        });

        it('keeps today\'s empty state where there is no This PC', () => {
            render([]);

            expect(el('this-pc-start')).toBeNull();
            expect(el('connections-empty-state')!.textContent).toContain('No connections yet');
        });

        it('lists This PC as a row once there is a connection of the user\'s own', () => {
            render([owned, thisPc()]);

            expect(el('this-pc-start')).toBeNull();
            expect(fixture.nativeElement.querySelectorAll('[data-testid="connection-row"]').length).toBe(2);
        });

        it('shows neither while the list is loading', () => {
            render([thisPc()]);
            component.showLoadingSpinner = true;
            fixture.detectChanges();

            expect(el('this-pc-start')).toBeNull();
        });
    });

    describe('importing a connections file', () => {
        const aws = { connectionName: 'AWS prod', accessKey: 'AKIA', secretKey: 's', serviceEndpoint: '',
            type: ConnectionTypeEnum.local, assumeRole: true,
            roleArn: 'arn:aws:iam::123456789012:role/sv', externalId: 'x' } as S3Connection;
        const minio = { connectionName: 'MinIO', accessKey: 'k', secretKey: 's',
            serviceEndpoint: 'http://localhost:9000', pathStyle: true,
            type: ConnectionTypeEnum.local } as S3Connection;

        const created = () => vi.mocked(connService.createConnection).mock.calls.map(([c]) => c);
        const lastConfirm = () => confirmations[confirmations.length - 1];

        beforeEach(() => {
            connService.createConnection.mockReturnValue(of({ corsOutcomes: [], connectionId: 'new' }));
        });

        const importFile = (entries: unknown) => new Promise<void>(resolve => {
            const file = new File([JSON.stringify(entries)], 'connections.json', { type: 'application/json' });
            const input = document.createElement('input');
            input.type = 'file';
            Object.defineProperty(input, 'files', { value: [file] });
            // The summary is the last thing an import does, after every entry has been tried.
            const summarize = (component as any).showImportResult.bind(component);
            vi.spyOn(component as any, 'showImportResult').mockImplementation((...args: unknown[]) => {
                summarize(...args);
                resolve();
            });
            packaged(() => component.importConnections({ target: input } as unknown as Event));
        });

        // The device form saves an AWS connection with a blank endpoint, so the file the
        // export writes for it must read back.
        it('reads back an AWS connection, which has no endpoint', async () => {
            await importFile([aws, minio]);

            expect(created().map(c => c.connectionName)).toEqual(['AWS prod', 'MinIO']);
            expect(created()[0].serviceEndpoint).toBe('');
            expect(created()[0].roleArn).toBe('arn:aws:iam::123456789012:role/sv');
            expect(created()[1].pathStyle).toBe(true);
            expect(lastConfirm().message).toBe('Imported 2 connections.');
        });

        it('reads an entry without the endpoint key as AWS', async () => {
            const { serviceEndpoint, ...noEndpoint } = aws;
            await importFile([noEndpoint]);

            expect(created().length).toBe(1);
            expect(created()[0].serviceEndpoint).toBe('');
        });

        it('still refuses an entry without keys', async () => {
            await importFile([{ ...minio, secretKey: '' }]);

            expect(created()).toEqual([]);
            expect(lastConfirm().message)
                .toBe('Nothing was imported. Could not import 1: "MinIO": its access key or secret key is missing.');
        });

        // One bad entry is named, with its reason, and does not hold up the others.
        it('names an entry with an unusable endpoint and imports the rest', async () => {
            await importFile([{ ...minio, connectionName: 'Broken', serviceEndpoint: 'ht!tp://x' }, aws]);

            expect(created().map(c => c.connectionName)).toEqual(['AWS prod']);
            expect(lastConfirm().message).toBe('Imported 1 connection. Could not import 1: "Broken": its service endpoint is not a valid address.');
        });

        it('says so when the file holds no connections', async () => {
            await importFile([]);

            expect(created()).toEqual([]);
            expect(lastConfirm().message).toBe('The file holds no connections.');
        });
    });
    describe('shares on a packaged client', () => {

        beforeEach(() => {
            flags['CONNECTION_SHARING'] = true;
            flags['RECEIVE_SHARED_CONNECTIONS'] = true;
            flags['DISABLE_LOGIN'] = false;
        });

        // Rebuilt under the target: sharingEnabled is a field initialiser.
        const packagedComponent = (run: () => void, target = 'extension') => packaged(() => {
            fixture = TestBed.createComponent(S3ConnectionsComponent);
            component = fixture.componentInstance;
            run();
        }, target);
        const lastConfirm = () => confirmations[confirmations.length - 1] as any;

        // Signed out, every share endpoint is a 401 the user never asked for.
        it('asks nothing about shares while signed out', () => packagedComponent(() => {
            accountAccess$.next('signed-out');
            component.ngOnInit();

            expect(shares.list).not.toHaveBeenCalled();
            expect(shares.pending).not.toHaveBeenCalled();
        }));

        it('loads counts and invitations once the account is ready', () => packagedComponent(() => {
            shares.list.mockReturnValue(of([grant({ shareId: 's1', connectionId: 'k1' })]));
            accountAccess$.next('signed-out');
            component.ngOnInit();

            accountAccess$.next('waiting');
            expect(shares.list).not.toHaveBeenCalled();

            accountAccess$.next('ready');
            expect(shares.list).toHaveBeenCalledTimes(1);
            expect(shares.pending).toHaveBeenCalledTimes(1);
            expect(component.recipientsOf('k1')).toEqual(['bob@acme.io']);
        }));

        it('forgets them on signing out', () => packagedComponent(() => {
            shares.list.mockReturnValue(of([grant({ shareId: 's1', connectionId: 'k1' })]));
            shares.pending.mockReturnValue(of([{ connectionId: 'c9' } as PendingInvitation]));
            accountAccess$.next('ready');
            component.ngOnInit();

            accountAccess$.next('signed-out');

            expect(component.recipientsOf('k1')).toEqual([]);
            expect(component.pendingInvitations).toEqual([]);
        }));

        it('drops an answer that lands after signing out', () => packagedComponent(() => {
            const slow = new Subject<PendingInvitation[]>();
            shares.pending.mockReturnValue(slow);
            accountAccess$.next('ready');
            component.ngOnInit();

            accountAccess$.next('signed-out');
            slow.next([{ connectionId: 'c9' } as PendingInvitation]);

            expect(component.pendingInvitations).toEqual([]);
        }));

        // A device connection has no account record to grant against.
        it('offers Share access on an account connection only', () => packagedComponent(() => {
            expect(component.canShareAccess(cloud)).toBe(true);
            expect(component.canShareAccess(device)).toBe(false);
            expect(component.canShareAccess(legacy)).toBe(false);
        }));

        it('offers no Share access on a connection shared with the user', () => packagedComponent(() => {
            expect(component.canShareAccess({ ...cloud, owned: false })).toBe(false);
        }));

        describe('the share button on a device connection', () => {

            it('is there for a device connection, and only there', () => packagedComponent(() => {
                expect(component.offersDeviceShare(device)).toBe(true);
                expect(component.offersDeviceShare(legacy)).toBe(true);
                expect(component.offersDeviceShare(cloud)).toBe(false);
            }));

            it('is not there without the sharing flag', () => {
                flags['CONNECTION_SHARING'] = false;
                packagedComponent(() => expect(component.offersDeviceShare(device)).toBe(false));
            });

            it('is not there where nobody can sign in', () => {
                flags['DISABLE_LOGIN'] = true;
                packagedComponent(() => expect(component.offersDeviceShare(device)).toBe(false));
            });

            it('asks a signed-out user to sign in or create an account', () => packagedComponent(() => {
                accountAccess$.next('signed-out');
                component.ngOnInit();

                component.onShareDeviceConnection(device);

                const asked = lastConfirm();
                expect(asked.message).toContain('Sharing works with connections on your Stream Vessel Cloud account');
                expect(asked.message).toContain('move On this laptop to your account');
                expect(asked.acceptLabel).toBe('Sign in or create an account');
                expect(analytics.trackSignInPromptShown).toHaveBeenCalledWith('device_share');

                asked.accept();

                expect(analytics.trackSignInPromptClicked).toHaveBeenCalledWith('device_share');
                expect(auth.login).toHaveBeenCalledWith('/s3-connections', 'device_share');
                expect(promote.promote).not.toHaveBeenCalled();
            }));

            it('moves a signed-in user\'s connection to the account, then opens the share dialog on it', () => packagedComponent(() => {
                const moved = { ...device, connectionId: 'k9', type: 'cloud', owned: true } as S3Connection;
                promote.promote.mockReturnValue(of({ connection: moved, corsOutcomes: [] }));
                accountAccess$.next('ready');
                component.ngOnInit();

                component.onShareDeviceConnection(device);

                const asked = lastConfirm();
                expect(asked.header).toBe('Move to your account to share');
                expect(asked.acceptLabel).toBe('Move and share');
                expect(asked.message).toContain('Sharing works with connections on your Stream Vessel Cloud account');
                expect(shareDialog.openForConnection).not.toHaveBeenCalled();

                asked.accept();

                expect(promote.promote).toHaveBeenCalledWith(device);
                expect(shareDialog.openForConnection).toHaveBeenCalledWith({ connectionId: 'k9', connectionName: 'On this laptop', owned: true });
            }));

            it('opens no share dialog when the move fails', () => packagedComponent(() => {
                promote.promote.mockReturnValue(throwError(() => new Error('boom')));
                accountAccess$.next('ready');
                component.ngOnInit();

                component.onShareDeviceConnection(device);
                lastConfirm().accept();

                expect(shareDialog.openForConnection).not.toHaveBeenCalled();
            }));

            // The Move button is disabled for both; the share button must not be a way around it.
            it('starts no second move while one is in flight', () => packagedComponent(() => {
                promote.promote.mockReturnValue(new Subject<any>());
                accountAccess$.next('ready');
                component.ngOnInit();
                component.onShareDeviceConnection(device);
                lastConfirm().accept();
                const asked = confirmations.length;

                component.onShareDeviceConnection(device);

                expect(confirmations.length).toBe(asked);
                expect(promote.promote).toHaveBeenCalledTimes(1);
            }));

            // The account copy exists even though the device copy could not be removed.
            it('still opens the share dialog when only the cleanup after the move failed', () => packagedComponent(() => {
                const moved = { ...device, connectionId: 'k9', type: 'cloud', owned: true } as S3Connection;
                promote.promote.mockReturnValue(throwError(() => new AccountCopyLeftBehindError(new Error('x'), moved)));
                accountAccess$.next('ready');
                component.ngOnInit();

                component.onShareDeviceConnection(device);
                lastConfirm().accept();

                expect(shareDialog.openForConnection).toHaveBeenCalledWith({ connectionId: 'k9', connectionName: 'On this laptop', owned: true });
            }));

            it('opens no share dialog when the server never named the account copy', () => packagedComponent(() => {
                promote.promote.mockReturnValue(throwError(() => new AccountCopyLeftBehindError(new Error('x'))));
                accountAccess$.next('ready');
                component.ngOnInit();

                component.onShareDeviceConnection(device);
                lastConfirm().accept();

                expect(shareDialog.openForConnection).not.toHaveBeenCalled();
            }));

            it('moves nothing again once the account already holds a copy', () => packagedComponent(() => {
                promote.promote.mockReturnValue(throwError(() => new AccountCopyLeftBehindError(new Error('x'))));
                accountAccess$.next('ready');
                component.ngOnInit();
                component.onShareDeviceConnection(device);
                lastConfirm().accept();
                const asked = confirmations.length;

                component.onShareDeviceConnection(device);

                expect(confirmations.length).toBe(asked);
                expect(promote.promote).toHaveBeenCalledTimes(1);
                expect(messages.showWarn).toHaveBeenCalledWith(expect.stringContaining('is already in your account'));
            }));

            it('stops asking for counts once signed out, even from a dialog that closes later', () => packagedComponent(() => {
                accountAccess$.next('ready');
                component.ngOnInit();
                accountAccess$.next('signed-out');
                shares.list.mockClear();

                component.onShare(cloud);

                expect(shares.list).not.toHaveBeenCalled();
            }));

            it('sends a user with the terms outstanding to review them', () => packagedComponent(() => {
                accountAccess$.next('terms');
                component.ngOnInit();

                component.onShareDeviceConnection(device);
                const asked = lastConfirm();
                expect(asked.acceptLabel).toBe('Review the terms');
                asked.accept();

                expect(router.navigate).toHaveBeenCalledWith(['/', 'my-profile']);
                expect(promote.promote).not.toHaveBeenCalled();
            }));

            it('leaves the plain move worded as it was', () => packagedComponent(() => {
                accountAccess$.next('ready');
                component.ngOnInit();

                component.onPromote(device);

                const asked = lastConfirm();
                expect(asked.header).toBe('Move to your account');
                expect(asked.acceptLabel).toBeUndefined();
                expect(asked.message).not.toContain('Sharing works');
            }));
        });

        it('offers no Share access on desktop, whatever the flag says', () => packagedComponent(() => {
            expect(component.canShareAccess(cloud)).toBe(false);
        }, 'desktop'));
    });

    describe('Share…', () => {
        it('opens the Share dialog on a connection shared with you, limited to its place, and recounts nothing', () => {
            shares.list.mockClear();
            component.onShare({ connectionId: 'c2', connectionName: 'Press', type: ConnectionTypeEnum.cloud, owned: false,
                bucketPath: 'brand/press' } as S3Connection);
            expect(shareDialog.openForConnection).toHaveBeenCalledWith(
                { connectionId: 'c2', connectionName: 'Press', owned: false, bucketPath: 'brand/press' });
            expect(shares.list).not.toHaveBeenCalled();
        });

        it('opens the Share dialog on an Azure connection', () => {
            component.onShare({ connectionId: 'z1', connectionName: 'Blobs', connector: 'azure', type: ConnectionTypeEnum.cloud,
                owned: true } as unknown as S3Connection);
            expect(shareDialog.openForConnection).toHaveBeenCalledWith(
                { connectionId: 'z1', connectionName: 'Blobs', connector: 'azure', owned: true });
        });

        it('draws one Share… on each row, wired to the dialog', () => {
            vi.spyOn(component, 'aiAgentsLinkShown', 'get').mockReturnValue(true);
            vi.spyOn(component, 'sharingEnabled', 'get').mockReturnValue(true);
            listed([{ ...owned, type: ConnectionTypeEnum.cloud } as S3Connection,
                { ...shared, type: ConnectionTypeEnum.cloud } as S3Connection]);
            fixture.detectChanges();
            const buttons = (testid: string) => fixture.nativeElement.querySelectorAll(`[data-testid="${testid}"]`) as NodeListOf<HTMLElement>;
            expect(buttons('connection-row-share').length).toBe(1);
            expect(buttons('connection-row-share')[0].getAttribute('aria-label')).toBe('Share Mine');
            buttons('connection-row-share')[0].click();
            expect(shareDialog.openForConnection).toHaveBeenLastCalledWith(expect.objectContaining({ connectionId: 'c1', owned: true }));
            expect(buttons('shared-connection-share').length).toBe(1);
            buttons('shared-connection-share')[0].click();
            expect(shareDialog.openForConnection).toHaveBeenLastCalledWith(expect.objectContaining({ connectionId: 'c2', owned: false }));
        });

        it('opens for an Azure connection, naming its connector', () => {
            vi.spyOn(component, 'aiAgentsLinkShown', 'get').mockReturnValue(true);
            const azure = { connectionId: 'z1', connectionName: 'Blobs', connector: 'azure', type: ConnectionTypeEnum.cloud, owned: false } as unknown as Connection;
            expect(component.offersShare(azure)).toBe(true);
            component.onShare(azure);
            expect(shareDialog.openForConnection).toHaveBeenLastCalledWith(
                { connectionId: 'z1', connectionName: 'Blobs', connector: 'azure', owned: false });
        });

        it('is offered on a connection shared with you only where AI apps are, and never on one kept on this device', () => {
            const theirs = { connectionId: 'c2', connectionName: 'Theirs', type: ConnectionTypeEnum.cloud, owned: false } as S3Connection;
            const aiShown = vi.spyOn(component, 'aiAgentsLinkShown', 'get').mockReturnValue(true);
            expect(component.offersShare(theirs)).toBe(true);
            expect(component.offersShare({ connectionId: 'c3', connectionName: 'Local', type: ConnectionTypeEnum.local } as S3Connection),
                'a device connection keeps its own button').toBe(false);
            aiShown.mockReturnValue(false);
            expect(component.offersShare(theirs)).toBe(false);
        });
    });

    describe('the invitations block', () => {
        const pendingInvitation = (over: Partial<PendingInvitation> = {}): PendingInvitation => ({
            connectionId: 'c9', ownerEmail: 'alice@acme.io', connectionName: 'Acme staging',
            scopes: [{ shareId: 's1', bucket: 'media', keyPrefix: '', permission: 'READ' }],
            ...over,
        });

        beforeEach(() => {
            flags['RECEIVE_SHARED_CONNECTIONS'] = true;
        });

        it('loads invitations alongside connections and passes them to the block', () => {
            shares.pending.mockReturnValue(of([pendingInvitation()]));
            component.ngOnInit();

            expect(component.pendingInvitations).toEqual([pendingInvitation()]);
        });

        it('does not ask for invitations when the receiving flag is off', () => {
            flags['RECEIVE_SHARED_CONNECTIONS'] = false;
            component.ngOnInit();

            expect(shares.pending).not.toHaveBeenCalled();
        });

        it('refreshes connections and invitations after accepting', () => {
            shares.accept.mockReturnValue(of(void 0));
            component.ngOnInit();
            connService.listConnections.mockClear();
            shares.pending.mockClear();

            component.onAcceptInvitation('c9');

            expect(shares.accept).toHaveBeenCalledWith('c9');
            expect(connService.listConnections).toHaveBeenCalled();
            expect(shares.pending).toHaveBeenCalled();
        });

        // The invitation is already gone -- someone acted on it elsewhere -- so a refresh
        // shows the truth and there is nothing left to report as a failure.
        it('refreshes rather than erroring when accept 404s', () => {
            shares.accept.mockReturnValue(throwError(() => ({ status: 404 })));
            component.ngOnInit();
            connService.listConnections.mockClear();

            expect(() => component.onAcceptInvitation('c9')).not.toThrow();
            expect(connService.listConnections).toHaveBeenCalled();
        });

        it('refreshes connections and invitations after declining', () => {
            shares.decline.mockReturnValue(of(void 0));
            component.ngOnInit();
            connService.listConnections.mockClear();
            shares.pending.mockClear();

            component.onDeclineInvitation('c9');

            expect(shares.decline).toHaveBeenCalledWith('c9', 'invitation');
            expect(connService.listConnections).toHaveBeenCalled();
            expect(shares.pending).toHaveBeenCalled();
        });

        // A 404 here is the outcome decline asked for: the invitation is gone either way.
        it('treats a 404 on decline as success', () => {
            shares.decline.mockReturnValue(throwError(() => ({ status: 404 })));
            component.ngOnInit();
            connService.listConnections.mockClear();

            expect(() => component.onDeclineInvitation('c9')).not.toThrow();
            expect(connService.listConnections).toHaveBeenCalled();
        });

        it('preserves the active tab across a refresh the user did not ask for', () => {
            listed([owned, shared]);
            component.ngOnInit();
            component.activeTabIndex = 1;

            shares.accept.mockReturnValue(of(void 0));
            component.onAcceptInvitation('c9');

            expect(component.activeTabIndex).toBe(1);
        });

        it('lands on the shared tab when the first thing you accept is also all you have', () => {
            listed([]);
            component.ngOnInit();
            expect(component.activeTabIndex).toBe(0);

            listed([shared]);
            shares.accept.mockReturnValue(of(void 0));
            component.onAcceptInvitation('c9');

            expect(component.activeTabIndex).toBe(1);
        });

        it('ignores a slow first load that resolves after the list was refreshed', () => {
            const slow = new Subject<PendingInvitation[]>();
            shares.pending.mockReturnValue(slow);
            component.ngOnInit();

            shares.pending.mockReturnValue(of([]));
            shares.decline.mockReturnValue(of(void 0));
            component.onDeclineInvitation('c9');

            slow.next([pendingInvitation()]);

            expect(component.pendingInvitations).toEqual([]);
        });
    });

    describe('leaving a connection you accepted', () => {

        it('offers Leave on the Shared with me row, wired to the confirmation', () => {
            listed([shared]);
            fixture.detectChanges();

            const leaveButtons = fixture.nativeElement.querySelectorAll('[data-testid="shared-connection-leave"]');
            expect(leaveButtons.length).toBe(1);

            leaveButtons[0].click();
            expect(confirmation.confirm).toHaveBeenCalled();
        });

        it('does not decline until Leave is confirmed', () => {
            shares.decline.mockReturnValue(of(void 0));

            component.onLeaveConnection(shared);
            expect(shares.decline).not.toHaveBeenCalled();

            vi.mocked(confirmation.confirm).mock.lastCall[0].accept();
            expect(shares.decline).toHaveBeenCalledWith('c2', 'accepted_connection');
        });

        // Nothing anywhere reports a decline to the sharer, so the copy must not imply
        // it does.
        it('does not imply the owner is told', () => {
            component.onLeaveConnection(shared);

            const message = vi.mocked(confirmation.confirm).mock.lastCall[0].message as string;
            expect(message).toContain('anna@acme.io');
            expect(message.toLowerCase()).not.toContain('let them know');
            expect(message.toLowerCase()).not.toContain('notify');
        });

        it('removes the connection from the list once left', () => {
            listing([shared]);
            shares.decline.mockReturnValue(of(void 0));
            listed([]);

            component.onLeaveConnection(shared);
            vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

            expect(component.sharedConnections).toEqual([]);
        });

        for (const [status, gone] of [[404, true], [500, false], [0, false]] as const) {
            it(`${gone ? 'forgets' : 'keeps'} the explorer state when Leave answers ${status}`, () => {
                const panes = spyObj<ExplorerPanesService>('ExplorerPanesService', ['forgetConnection']);
                (component as any).panes = panes;
                shares.decline.mockReturnValue(throwError(() => ({ status })));
                vi.spyOn(console, 'error').mockImplementation(() => undefined);

                component.onLeaveConnection(shared);
                vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

                expect(vi.mocked(stateService.clearConnectionState).mock.calls.length).toBe(gone ? 1 : 0);
                expect(vi.mocked(panes.forgetConnection).mock.calls.length).toBe(gone ? 1 : 0);
            });
        }

        it("clears the explorer's saved state for the connection you left", () => {
            shares.decline.mockReturnValue(of(void 0));

            component.onLeaveConnection(shared);
            vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

            expect(stateService.clearConnectionState).toHaveBeenCalledWith('c2');
        });
    });


    describe('the way in for someone with an account', () => {

        let originalTarget: string;

        beforeEach(() => { originalTarget = environment.target; });
        afterEach(() => environment.target = originalTarget);

        function el(testId: string): HTMLElement | null {
            return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
        }

        // Async because the banner starts hidden and appears only once the store has
        // said it was not dismissed — a dismissed banner must never flash on the way in.
        const renderPackaged = async (connections: S3Connection[]) => {
            environment.target = 'extension';
            flags['DISABLE_LOGIN'] = false;
            listed(connections);
            fixture = TestBed.createComponent(S3ConnectionsComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();
            component.ngOnInit();
            await fixture.whenStable();
            fixture.detectChanges();
        };

        it('makes the case beside the connections they already have', async () => {
            await renderPackaged([device]);

            expect(el('connections-sign-in')).toBeTruthy();
            expect(el('empty-state-sign-in')).toBeFalsy();
        });

        it('makes it in the empty state instead, when there is nothing to sit beside', async () => {
            await renderPackaged([]);

            expect(el('empty-state-sign-in')).toBeTruthy();
            expect(el('connections-sign-in')).toBeFalsy();
        });

        it('says neither thing once they are signed in', async () => {
            await renderPackaged([device]);

            signedIn$.next(true);
            fixture.detectChanges();

            expect(el('connections-sign-in')).toBeFalsy();
            expect(el('empty-state-sign-in')).toBeFalsy();
        });

        it('offers nothing on the web, where signed out means the login page', () => {
            environment.target = 'web';
            listed([device]);
            fixture = TestBed.createComponent(S3ConnectionsComponent);
            fixture.detectChanges();

            expect(el('connections-sign-in')).toBeFalsy();
        });

        it('signs in from here, and comes back here', async () => {
            await renderPackaged([device]);

            el('connections-sign-in')!.querySelector('button')!.click();

            expect(auth.login).toHaveBeenCalledWith('/s3-connections', 'connections_banner');
        });

        it('records the click as the connections_banner prompt', async () => {
            await renderPackaged([device]);

            el('connections-sign-in')!.querySelector('button')!.click();

            expect(analytics.trackSignInPromptClicked).toHaveBeenCalledWith('connections_banner');
        });

        it('reports the banner shown once it has something to sit beside', async () => {
            await renderPackaged([device]);

            expect(analytics.trackSignInPromptShown).toHaveBeenCalledTimes(1);

            expect(analytics.trackSignInPromptShown).toHaveBeenCalledWith('connections_banner');
        });

        it('stays gone once dismissed, on this visit and the next', async () => {
            await renderPackaged([device]);

            el('connections-sign-in-dismiss')!.click();
            fixture.detectChanges();

            expect(el('connections-sign-in')).toBeFalsy();
            expect(analytics.trackSignInPromptDismissed).toHaveBeenCalledWith('connections_banner', true);

            await renderPackaged([device]);
            expect(el('connections-sign-in')).toBeFalsy();
        });

        it('does not report a banner shown behind the empty state', async () => {
            await renderPackaged([]);

            expect(analytics.trackSignInPromptShown).not.toHaveBeenCalled();
        });

        it('does not report the banner again once it is already reported', async () => {
            await renderPackaged([device]);
            analytics.trackSignInPromptShown.mockClear();

            listed([device]);
            component.getConnections();
            fixture.detectChanges();

            expect(analytics.trackSignInPromptShown).not.toHaveBeenCalled();
        });

        it('reports again once the banner returns after being signed in', async () => {
            await renderPackaged([device]);
            analytics.trackSignInPromptShown.mockClear();

            signedIn$.next(true);
            fixture.detectChanges();
            signedIn$.next(false);
            fixture.detectChanges();

            expect(analytics.trackSignInPromptShown).toHaveBeenCalledTimes(1);

            expect(analytics.trackSignInPromptShown).toHaveBeenCalledWith('connections_banner');
        });
    });

    describe('maintenance', () => {
        const owned = (id: string): S3Connection => ({ connectionId: id, connectionName: id, accessKey: '', secretKey: '', serviceEndpoint: 'https://s3.example.com', type: ConnectionTypeEnum.local });

        beforeEach(() => {
            flags['MAINTENANCE'] = true;
            // Rebuilt after the flag, not before: the component reads it in a field initialiser.
            fixture = TestBed.createComponent(S3ConnectionsComponent);
            component = fixture.componentInstance;
        });

        it('opens the Maintenance page on the row connection', () => {
            component.onMaintenance(owned('c1'));

            expect(router.navigate).toHaveBeenCalledWith(['maintenance'], { queryParams: { connection: 'c1' } });
        });

        it('badges a row with its stale count, a question mark when never checked, nothing when clean', fakeAsync(() => {
            void maintenanceStore.set('c1', { checkedAt: '2026-09-20T10:00:00Z', total: 3, stale: 2, bucketsChecked: 1, bucketsFailed: 0 });
            void maintenanceStore.set('c3', { checkedAt: '2026-09-20T10:00:00Z', total: 0, stale: 0, bucketsChecked: 1, bucketsFailed: 0 });
            fixture.detectChanges();
            tick();

            expect(component.badgeOf(owned('c1'))).toEqual({ value: '2', severity: 'danger' });
            expect(component.badgeOf(owned('c2'))).toEqual({ value: '?', severity: 'secondary' });
            expect(component.badgeOf(owned('c3'))).toBeNull();
        }));

        it('says what the badge means, and names no number when there is none', fakeAsync(() => {
            void maintenanceStore.set('c1', { checkedAt: '2026-09-20T10:00:00Z', total: 3, stale: 2, bucketsChecked: 1, bucketsFailed: 0 });
            void maintenanceStore.set('c3', { checkedAt: '2026-09-20T10:00:00Z', total: 0, stale: 0, bucketsChecked: 1, bucketsFailed: 0 });
            fixture.detectChanges();
            tick();

            expect(component.maintenanceLabel(owned('c1'))).toBe('Maintenance, 2 older than 7 days');
            expect(component.maintenanceLabel(owned('c2'))).toBe('Maintenance, not checked yet');
            expect(component.maintenanceLabel(owned('c3'))).toBe('Maintenance');
        }));

        it('forgets a deleted connection', fakeAsync(() => {
            void maintenanceStore.set('c1', { checkedAt: '2026-09-20T10:00:00Z', total: 3, stale: 2, bucketsChecked: 1, bucketsFailed: 0 });
            connService.deleteConnection.mockReturnValue(of(undefined));
            listed([]);
            fixture.detectChanges();
            tick();

            component.onDelete(owned('c1'));
            vi.mocked(confirmation.confirm).mock.lastCall[0].accept();
            tick();

            void maintenanceStore.get('c1').then(s => expect(s).toBeUndefined());
            tick();
        }));

        // The explorer outlives this page; left alone, its panes list the deleted connection on
        // the way back, and on desktop no listing could tell it was gone.
        it('empties the explorer panes open on a deleted connection', () => {
            const panes = spyObj<ExplorerPanesService>('ExplorerPanesService', ['forgetConnection']);
            (component as any).panes = panes;
            connService.deleteConnection.mockReturnValue(of(undefined));

            component.onDelete(owned('c1'));
            vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

            expect(panes.forgetConnection).toHaveBeenCalledTimes(1);

            expect(panes.forgetConnection).toHaveBeenCalledWith('c1');
        });

        // The delete runs through the S3 service for every connector, which cannot tell them apart.
        it('names the connector of the connection it deletes', () => {
            connService.deleteConnection.mockReturnValue(of(undefined));
            const row = webdavRow();

            component.onDelete(row);
            vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

            expect(connService.deleteConnection).toHaveBeenCalledWith(row.connectionId, { connector: 'webdav' });
        });

        // Refused an Edit button until 3a, on the reasoning that WebDAV is made by
        // signing in like Drive and GitHub. See canEdit for why that was wrong.
        it('lets a WebDAV connection be edited, not only an S3 one', () => {
            expect(component.canEdit(webdavRow())).toBe(true);
        });

        it('opens the WebDAV form on the connection being edited', () => {
            component.onEdit(webdavRow());

            const [component_, config] = vi.mocked(dialog.open).mock.lastCall;
            expect(component_).toBe(WebDavConnectionComponent);
            expect((config.data as any).connection.connectionId).toBe('w1');
        });

        /**
         * test() grants the NEW host before anything is saved, so an address that moved
         * leaves the old one granted for good unless the edit hands it back. Which
         * origins actually come back is decided in connection-origins.revoke.spec.ts;
         * what matters here is that a saved edit asks, and a cancelled one does not.
         */
        it('offers the old host back after a saved edit', () => {
            const row = webdavRow();
            dialog.open.mockReturnValue({ onClose: of('w1') } as any);

            component.onEdit(row);

            expect(hostAccess.releaseAfterEdit).toHaveBeenCalled();
            const before = vi.mocked(hostAccess.releaseAfterEdit).mock.lastCall[0];
            expect(isWebDavConnection(before) && before.baseUrl).toBe('https://cloud.example.com');
        });

        // The list held at close still has the record under its old address, which keeps
        // the old host "in use" by the very connection that left it.
        it('measures what the edit freed against the refreshed list', () => {
            const moved = { ...webdavRow(), baseUrl: 'https://new.example.com' } as unknown as S3Connection;
            // Async like the real store, which reads chrome.storage behind a promise.
            const refreshed = new Subject<ReturnType<typeof result>>();
            connService.listConnections.mockReturnValue(refreshed);
            dialog.open.mockReturnValue({ onClose: of('w1') } as any);

            component.onEdit(webdavRow());
            refreshed.next(result([moved]));

            expect(hostAccess.releaseAfterEdit).toHaveBeenCalledTimes(1);
            expect(vi.mocked(hostAccess.releaseAfterEdit).mock.lastCall[1]).toEqual([moved]);
        });

        // Nothing was written, so nothing stopped being needed.
        it('asks for nothing back when the edit was cancelled', () => {
            dialog.open.mockReturnValue({ onClose: of(undefined) } as any);

            component.onEdit(webdavRow());

            expect(hostAccess.releaseAfterEdit).not.toHaveBeenCalled();
        });

        /**
         * Test grants the host before anything is saved, so a dialog closed without saving
         * — by Cancel or by its X, which both close with nothing — hands back what it was
         * granted. The dialog reports into the DialogGrants it was opened with; which origins actually
         * come back is decided in connection-origins.revoke.spec.ts.
         */
        it('gives back what a cancelled dialog was granted', () => {
            dialog.open.mockImplementation((_c: unknown, config: any) => {
                config.data.grants.add(['https://abandoned.example.com/*']);
                return { onClose: of(undefined) } as any;
            });

            component.onEdit(webdavRow());

            expect(hostAccess.releaseUnsaved).toHaveBeenCalledWith(['https://abandoned.example.com/*'], expect.any(Array));
        });

        it('gives nothing back for a dialog that saved', () => {
            dialog.open.mockReturnValue({ onClose: of('w1') } as any);

            component.onEdit(webdavRow());

            expect(hostAccess.releaseUnsaved).not.toHaveBeenCalled();
        });

        /**
         * The list is handed over as it stands, before getConnections() refreshes it —
         * release() matches by id, so the deleted connection being in it is expected.
         * Which origins actually come back is decided in connection-origins.revoke.spec.ts;
         * what matters here is that the deletion asks at all.
         */
        it('offers the deleted connection\'s host access back', fakeAsync(() => {
            connService.deleteConnection.mockReturnValue(of(undefined));
            listed([owned('c1'), owned('c2')]);
            fixture.detectChanges();
            tick();

            component.onDelete(owned('c1'));
            vi.mocked(confirmation.confirm).mock.lastCall[0].accept();
            tick();

            expect(hostAccess.release).toHaveBeenCalled();
            const [deleted, remaining] = vi.mocked(hostAccess.release).mock.lastCall;
            expect(deleted.connectionId).toBe('c1');
            expect(remaining.map(c => c.connectionId)).toContain('c2');
        }));

        describe('the exposure chip', () => {
            const exposure = (over: {
                publicBuckets?: string[];
                checked?: number;
                unknown?: number;
                ofBuckets?: number;
            }) => ({ checkedAt: '2026-09-20T10:00:00Z', publicBuckets: [], checked: 0, unknown: 0, ...over });

            it('counts the public buckets, independent of how the run was scoped', fakeAsync(() => {
                void maintenanceStore.setExposure('c1', exposure({ publicBuckets: ['a', 'b', 'c'], checked: 9, unknown: 3 }));
                void maintenanceStore.setExposure('c2', exposure({ publicBuckets: ['x'], checked: 2, ofBuckets: 20 }));
                fixture.detectChanges();
                tick();

                expect(component.exposureBadgeOf(owned('c1'))).toEqual({ count: 3 });
                expect(component.exposureBadgeOf(owned('c2'))).toEqual({ count: 1 });
            }));

            it('is null when nothing is public and when the connection was never checked', fakeAsync(() => {
                void maintenanceStore.setExposure('c1', exposure({ publicBuckets: [], checked: 5 }));
                fixture.detectChanges();
                tick();

                expect(component.exposureBadgeOf(owned('c1'))).toBeNull();
                expect(component.exposureBadgeOf(owned('c2'))).toBeNull();
            }));

            it('reads like a sentence, for the tooltip and the screen reader alike', fakeAsync(() => {
                void maintenanceStore.setExposure('c1', exposure({ publicBuckets: ['a', 'b', 'c'], checked: 9, unknown: 3 }));
                fixture.detectChanges();
                tick();

                expect(component.exposureLabel(owned('c1'))).toBe('3 of 12 buckets can be read by anyone, 3 could not be checked');
                expect(component.exposureLabel(owned('c2'))).toBe('');
            }));

            // Round 3: this tooltip composed the same false-precision sentence as the two Maintenance-
            // card branches, quoting `ofBuckets` (the connection's whole bucket count) as if the run
            // had read it. A capped run must disclose its scope, never fold it into "can be read by
            // anyone"'s own denominator. Round 4: and that disclosure is a sentence of its own,
            // the same one the card appends after the bucket names.
            it('discloses a capped run\'s scope in its own sentence, never as the "can be read by anyone" denominator', fakeAsync(() => {
                void maintenanceStore.setExposure('c1', exposure({ publicBuckets: ['x'], checked: 2, ofBuckets: 20 }));
                fixture.detectChanges();
                tick();

                const label = component.exposureLabel(owned('c1'));
                expect(label)
                    .toBe('1 of 2 buckets can be read by anyone. The connection has 20 buckets; the rest were not checked.');
                expect(label).not.toContain('1 of 20');
            }));

            it('is absent when nothing is public, absent when never checked, present with the count otherwise', fakeAsync(() => {
                void maintenanceStore.setExposure('c1', exposure({ publicBuckets: [], checked: 5 }));
                void maintenanceStore.setExposure('c3', exposure({ publicBuckets: ['a', 'b', 'c'], checked: 9, unknown: 3 }));
                listed([owned('c1'), owned('c2'), owned('c3')]);
                fixture.detectChanges();
                tick();
                fixture.detectChanges();

                const rows = fixture.nativeElement.querySelectorAll('[data-testid="connection-row"]');
                const chipIn = (row: HTMLElement) => row.querySelector('[data-testid="connection-row-exposure-badge"]');
                expect(chipIn(rows[0])).toBeNull(); // c1: checked, none public
                expect(chipIn(rows[1])).toBeNull(); // c2: never checked
                const chip = chipIn(rows[2]);
                expect(chip).not.toBeNull();
                expect(chip!.textContent!.trim()).toContain('3');
                expect(chip!.classList.contains('p-badge-warn')).toBe(true);
                expect(chip!.querySelector('.pi-lock-open')).not.toBeNull();
                expect(chip!.getAttribute('aria-label')).toBe('3 of 12 buckets can be read by anyone, 3 could not be checked');
            }));

            // Round 3: a rendered-DOM assertion, not only a call to `exposureLabel` — a passing
            // unit test on the wording helper alone is exactly what let this class of defect
            // survive twice before the clause was extracted to one place both call sites share.
            it('discloses a capped run in the rendered tooltip and aria-label, never as a bare denominator', fakeAsync(() => {
                void maintenanceStore.setExposure('c1', exposure({ publicBuckets: ['x'], checked: 2, ofBuckets: 20 }));
                listed([owned('c1')]);
                fixture.detectChanges();
                tick();
                fixture.detectChanges();

                const chip = fixture.nativeElement.querySelector('[data-testid="connection-row-exposure-badge"]');
                expect(chip).not.toBeNull();
                const label = chip.getAttribute('aria-label');
                expect(label)
                    .toBe('1 of 2 buckets can be read by anyone. The connection has 20 buckets; the rest were not checked.');
                expect(label).not.toContain('1 of 20');
            }));

            it('is hidden when the MAINTENANCE flag is off', fakeAsync(() => {
                flags['MAINTENANCE'] = false;
                // Rebuilt after the flag, not before: the component reads it in a field initialiser.
                fixture = TestBed.createComponent(S3ConnectionsComponent);
                component = fixture.componentInstance;
                void maintenanceStore.setExposure('c1', exposure({ publicBuckets: ['a'], checked: 1 }));
                listed([owned('c1')]);
                fixture.detectChanges();
                tick();
                fixture.detectChanges();

                expect(fixture.nativeElement.querySelector('[data-testid="connection-row-exposure-badge"]')).toBeNull();
            }));

            it('is hidden for a connection the viewer does not own', fakeAsync(() => {
                const notOwned = { ...owned('c1'), owned: false } as S3Connection;
                void maintenanceStore.setExposure('c1', exposure({ publicBuckets: ['a'], checked: 1 }));
                listed([notOwned]);
                fixture.detectChanges();
                tick();
                fixture.detectChanges();

                expect(fixture.nativeElement.querySelector('[data-testid="connection-row-exposure-badge"]')).toBeNull();
            }));

            it('opens the Maintenance page for that connection when clicked', fakeAsync(() => {
                void maintenanceStore.setExposure('c1', exposure({ publicBuckets: ['a'], checked: 1 }));
                listed([owned('c1')]);
                fixture.detectChanges();
                tick();
                fixture.detectChanges();

                fixture.nativeElement.querySelector('[data-testid="connection-row-exposure-badge"]').click();

                expect(router.navigate).toHaveBeenCalledWith(['maintenance'], { queryParams: { connection: 'c1' } });
            }));
        });
    });

    // The trigger this task exists to build: a dialog reports the id it saved, never inferred
    // from a before/after diff of the listing — see the design's "The trigger" for the three
    // ways that diff misfires (a cancelled edit, a failed account half, a share arriving
    // mid-dialog). `latest()` is the Subject behind the dialog `dialog.open` most recently
    // returned (see the top-of-file fake).
    describe('checking exposure when a connection is saved', () => {
        const editTarget = { connectionId: 'c1', connectionName: 'Mine', type: ConnectionTypeEnum.cloud,
            owned: true, permission: 'FULL' } as S3Connection;
        const savedConnection = { connectionId: 'new-id', connectionName: 'New', type: ConnectionTypeEnum.cloud,
            accessKey: 'AK', secretKey: 'SK', serviceEndpoint: 'https://s3.example.com' } as S3Connection;

        // On the web the picker comes first; the form behind the S3 tile is the newest dialog.
        const createS3 = () => {
            component.createNewConnection();
            latest().next({ type: 's3', place: ConnectionTypeEnum.cloud });
        };
        const latest = () => closes[closes.length - 1];

        const report = (over: Partial<ExposureReport> = {}): ExposureReport => ({
            connectionId: 'new-id', checkedAt: '2026-09-21T00:00:00Z', buckets: [], ...over,
        });

        beforeEach(() => {
            flags['MAINTENANCE'] = true;
            // Rebuilt after the flag, not before: the component reads it in a field initialiser.
            fixture = TestBed.createComponent(S3ConnectionsComponent);
            component = fixture.componentInstance;
        });

        // B2: this is the one exposure surface that ran with no gate at all — every other one
        // (the chip, the wrench, the page guard) already checks `maintenanceEnabled`. Masked
        // pre-deploy only because the server answered every call `failure: 'endpoint'`.
        it('runs no check, and shows no toast, when the MAINTENANCE flag is off', fakeAsync(() => {
            flags['MAINTENANCE'] = false;
            fixture = TestBed.createComponent(S3ConnectionsComponent);
            component = fixture.componentInstance;
            listed([savedConnection]);
            createS3();

            latest().next({ connectionId: 'new-id' });
            tick();

            expect(maintenanceService.checkExposure).not.toHaveBeenCalled();
            expect(messages.showWarn).not.toHaveBeenCalled();
        }));

        it('refreshes the listing but checks nothing when a create is cancelled', () => {
            listed([savedConnection]);
            createS3();

            latest().next(undefined);

            expect(connService.listConnections).toHaveBeenCalledTimes(1);
            expect(maintenanceService.checkExposure).not.toHaveBeenCalled();
        });

        // The mechanism this design replaces fired here just as readily as on a save — there
        // is no signal in a bare onClose to tell a cancelled edit from a saved one.
        it('refreshes the listing but checks nothing when an edit is cancelled', () => {
            listed([editTarget]);
            component.onEdit(editTarget);

            latest().next(undefined);

            expect(connService.listConnections).toHaveBeenCalledTimes(1);
            expect(maintenanceService.checkExposure).not.toHaveBeenCalled();
        });

        it('checks nothing when the saved id is not in the refreshed listing', () => {
            // Deleted between save and refresh, or a share the viewer does not own.
            listed([]);
            createS3();

            latest().next({ connectionId: 'new-id' });

            expect(maintenanceService.checkExposure).not.toHaveBeenCalled();
        });

        it('checks the connection a create saved, once it is in the refreshed listing', () => {
            listed([savedConnection]);
            maintenanceService.checkExposure.mockReturnValue(of(report()));
            createS3();

            latest().next({ connectionId: 'new-id' });

            expect(maintenanceService.checkExposure).toHaveBeenCalledWith(savedConnection, { limit: EXPOSURE_SAVE_LIMIT, trigger: 'save' });
        });

        it('checks the connection an edit saved, once it is in the refreshed listing', () => {
            const edited = { ...editTarget, connectionName: 'Renamed' };
            listed([edited]);
            maintenanceService.checkExposure.mockReturnValue(of(report({ connectionId: 'c1' })));
            component.onEdit(editTarget);

            latest().next({ connectionId: 'c1' });

            expect(maintenanceService.checkExposure).toHaveBeenCalledWith(edited, { limit: EXPOSURE_SAVE_LIMIT, trigger: 'save' });
        });

        // A stale-read bug (reading `this.s3Connections` on the line after calling
        // `getConnections()`, rather than from inside its own `next:`) would still pass a test
        // that only asserts both calls happened, because a synchronous `of(...)` masks it. A
        // Subject that has not yet emitted is what makes the ordering observable.
        it('checks only after the listing refresh has resolved, not merely after both have happened', () => {
            const listing$ = new Subject<{
                connections: S3Connection[];
                accountFailed: boolean;
            }>();
            connService.listConnections.mockReturnValue(listing$);
            maintenanceService.checkExposure.mockReturnValue(of(report()));
            createS3();

            latest().next({ connectionId: 'new-id' });

            expect(maintenanceService.checkExposure).not.toHaveBeenCalled();

            listing$.next(result([savedConnection]));

            expect(maintenanceService.checkExposure).toHaveBeenCalledWith(savedConnection, { limit: EXPOSURE_SAVE_LIMIT, trigger: 'save' });
        });

        // I5: an unbounded save-time check can outlive the component — navigating away from
        // Connections must not leave the run's toast (or the store write behind it) to land
        // once nothing is looking.
        it('does not toast once the component has been destroyed, even if the run answers late', () => {
            const subject = new Subject<ExposureReport>();
            maintenanceService.checkExposure.mockReturnValue(subject);
            listed([savedConnection]);
            createS3();
            latest().next({ connectionId: 'new-id' });

            fixture.destroy();

            expect(subject.observed).toBe(false);

            subject.next(report({
                buckets: [{ bucket: 'b1', listing: 'public', objects: 'public', checkedAt: 'x' }],
            }));

            expect(messages.showWarn).not.toHaveBeenCalled();
        });

        // This component is not torn down by deleting one row, so `takeUntilDestroyed` alone
        // does not cover this — without the cancellation in `onDelete`, the run would finish
        // and re-create the `maintenance_exposure` record `remove` just dropped.
        it('cancels an in-flight save-time check for the connection it was for, once that connection is deleted', () => {
            const subject = new Subject<ExposureReport>();
            maintenanceService.checkExposure.mockReturnValue(subject);
            connService.deleteConnection.mockReturnValue(of(undefined));
            listed([savedConnection]);
            createS3();
            latest().next({ connectionId: 'new-id' });

            component.onDelete(savedConnection);
            vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

            expect(subject.observed).toBe(false);

            subject.next(report({
                buckets: [{ bucket: 'b1', listing: 'public', objects: 'public', checkedAt: 'x' }],
            }));

            expect(messages.showWarn).not.toHaveBeenCalled();
        });

        it('leaves an in-flight save-time check running when a different connection is deleted', () => {
            const subject = new Subject<ExposureReport>();
            maintenanceService.checkExposure.mockReturnValue(subject);
            connService.deleteConnection.mockReturnValue(of(undefined));
            listed([savedConnection]);
            createS3();
            latest().next({ connectionId: 'new-id' });

            component.onDelete(editTarget);
            vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

            expect(subject.observed).toBe(true);
        });

        // Finding 2 (round 3): a single tracked check let a second save's check go untracked
        // the moment it started, so deleting the *first* connection no longer cancelled
        // anything — the exact bug this mechanism exists to close, still reachable. The map
        // must hold both running checks at once and cancel only the one asked for.
        it('tracks two different connections\' checks independently, so a second save does not drop the first', () => {
            const subjectA = new Subject<ExposureReport>();
            const subjectB = new Subject<ExposureReport>();
            maintenanceService.checkExposure.mockReturnValueOnce(subjectA).mockReturnValueOnce(subjectB);
            connService.deleteConnection.mockReturnValue(of(undefined));
            listed([savedConnection, editTarget]);

            createS3();
            latest().next({ connectionId: 'new-id' });

            component.onEdit(editTarget);
            latest().next({ connectionId: 'c1' });

            expect(subjectA.observed).toBe(true);
            expect(subjectB.observed).toBe(true);

            component.onDelete(savedConnection);
            vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

            expect(subjectA.observed).toBe(false);
            expect(subjectB.observed).toBe(true);
        });

        it('cancels the same connection\'s previous check when it is saved again while still running', () => {
            const subjectFirst = new Subject<ExposureReport>();
            const subjectSecond = new Subject<ExposureReport>();
            maintenanceService.checkExposure.mockReturnValueOnce(subjectFirst).mockReturnValueOnce(subjectSecond);
            listed([savedConnection]);

            createS3();
            latest().next({ connectionId: 'new-id' });
            expect(subjectFirst.observed).toBe(true);

            createS3();
            latest().next({ connectionId: 'new-id' });

            expect(subjectFirst.observed).toBe(false);
            expect(subjectSecond.observed).toBe(true);
        });

        describe('the toast', () => {
            it('says nothing when nothing checked is public', fakeAsync(() => {
                listed([savedConnection]);
                maintenanceService.checkExposure.mockReturnValue(of(report({
                    buckets: [{ bucket: 'b1', listing: 'private', objects: 'private', checkedAt: 'x' }],
                })));
                createS3();

                latest().next({ connectionId: 'new-id' });
                tick();

                expect(messages.showWarn).not.toHaveBeenCalled();
            }));

            it('says nothing on a report that carries a failure', fakeAsync(() => {
                listed([savedConnection]);
                maintenanceService.checkExposure.mockReturnValue(of(report({
                    failure: { kind: 'buckets', message: 'listing failed' },
                })));
                createS3();

                latest().next({ connectionId: 'new-id' });
                tick();

                expect(messages.showWarn).not.toHaveBeenCalled();
            }));

            it('warns and names at most three public buckets, counting the rest', fakeAsync(() => {
                listed([savedConnection]);
                maintenanceService.checkExposure.mockReturnValue(of(report({
                    buckets: [
                        { bucket: 'b1', listing: 'public', objects: 'unknown', checkedAt: 'x' },
                        { bucket: 'b2', listing: 'public', objects: 'unknown', checkedAt: 'x' },
                        { bucket: 'b3', listing: 'public', objects: 'unknown', checkedAt: 'x' },
                        { bucket: 'b4', listing: 'public', objects: 'unknown', checkedAt: 'x' },
                        { bucket: 'b5', listing: 'private', objects: 'private', checkedAt: 'x' },
                    ],
                })));
                createS3();

                latest().next({ connectionId: 'new-id' });
                tick();

                expect(messages.showWarn).toHaveBeenCalledTimes(1);
                const message = vi.mocked(messages.showWarn).mock.lastCall[0] as string;
                expect(message).toContain('b1');
                expect(message).toContain('b2');
                expect(message).toContain('b3');
                expect(message).not.toContain('b4');
                expect(message).toContain('1 more');
            }));

            // `ofBuckets` comes off the report itself (§ maintenance.service.ts ExposureReport)
            // — not a second read of MaintenanceResultStore. `checkExposure` writing its store
            // summary before this emission is that method's own implementation detail; a
            // caller reading the store back out is a caller depending on an ordering nothing in
            // the types states. The spy assertion below is what would catch a regression back
            // to a store read.
            it('mentions how many buckets were left unchecked when the run was capped, from the report', fakeAsync(() => {
                vi.spyOn(maintenanceStore, 'getExposure');
                listed([savedConnection]);
                maintenanceService.checkExposure.mockReturnValue(of(report({
                    buckets: [{ bucket: 'b1', listing: 'public', objects: 'unknown', checkedAt: 'x' }],
                    ofBuckets: 100,
                })));
                createS3();

                latest().next({ connectionId: 'new-id' });
                tick();

                const message = vi.mocked(messages.showWarn).mock.lastCall[0] as string;
                expect(message).toContain('Checked 1 of 100');
                expect(maintenanceStore.getExposure).not.toHaveBeenCalled();
            }));

            it('says nothing about a cap when the report carries no ofBuckets', fakeAsync(() => {
                listed([savedConnection]);
                maintenanceService.checkExposure.mockReturnValue(of(report({
                    buckets: [{ bucket: 'b1', listing: 'public', objects: 'unknown', checkedAt: 'x' }],
                })));
                createS3();

                latest().next({ connectionId: 'new-id' });
                tick();

                const message = vi.mocked(messages.showWarn).mock.lastCall[0] as string;
                expect(message).not.toContain('Checked');
            }));

            // Pins what the fix round found: even when the store write behind checkExposure
            // has not happened at all (a rejected setExposure — quota, a full disk, anything),
            // the toast must still say the right thing, because it never touches the store.
            it('still says the right thing when the store write has not happened', fakeAsync(() => {
                // callFake, not returnValue: a Promise.reject constructed eagerly (whether or
                // not anything ever calls this spy) is an unhandled rejection by the time the
                // test ends. Nothing does call it here — checkExposure is mocked — which is
                // itself part of the point: this store method is never touched on the toast path.
                vi.spyOn(maintenanceStore, 'setExposure').mockImplementation(() => Promise.reject(new Error('quota')));
                vi.spyOn(maintenanceStore, 'getExposure');
                listed([savedConnection]);
                maintenanceService.checkExposure.mockReturnValue(of(report({
                    buckets: [{ bucket: 'b1', listing: 'public', objects: 'unknown', checkedAt: 'x' }],
                    ofBuckets: 100,
                })));
                createS3();

                latest().next({ connectionId: 'new-id' });
                tick();

                const message = vi.mocked(messages.showWarn).mock.lastCall[0] as string;
                expect(message).toContain('b1');
                expect(message).toContain('Checked 1 of 100');
                expect(maintenanceStore.getExposure).not.toHaveBeenCalled();
            }));
        });
    });

    // A test against a mocked MaintenanceService can only prove the component reads
    // report.ofBuckets correctly — it says nothing about whether checkExposure actually puts
    // it there. This block wires the real service (its own two leaf collaborators — the
    // bucket listing and the connector registry — stubbed, the same layering
    // S3LocalConnectionComponent's spec uses for DynamicS3ConnectionService) so a regression
    // in either half of the report → toast path is caught here, not only in maintenance.service.spec.ts.
    describe('the exposure toast, wired to the real MaintenanceService', () => {
        let connector: ReturnType<typeof fakeConnector>;

        beforeEach(() => {
            flags['MAINTENANCE'] = true;
            TestBed.resetTestingModule();
            connector = fakeConnector();
            TestBed.configureTestingModule({
                declarations: [S3ConnectionsComponent],
                imports: [TableModule, TagModule, TabsModule],
                schemas: [NO_ERRORS_SCHEMA],
                providers: [
                    { provide: KeyValueStorage, useClass: FakeKeyValueStorage },
                    { provide: DynamicS3ConnectionService, useValue: connService },
                    { provide: ConfirmationService, useValue: confirmation },
                    { provide: PromoteConnectionService, useValue: promote },
                    { provide: PackagedOriginAccessService, useValue: originAccess },
                    { provide: AppMessagesService, useValue: messages },
                    { provide: DialogService, useValue: dialog },
                    { provide: Router, useValue: router },
                    { provide: AnalyticsService, useValue: analytics },
                    { provide: ShareDialogService, useValue: shareDialog },
                    { provide: GitHubConnectDialogService, useValue: githubDialog },
                    { provide: RecordingsConnectDialogService, useValue: recordingsConnectDialog },
                    { provide: RecordingsArchiveDialogService, useValue: recordingsArchiveDialog },
                    { provide: ConnectionActivityDialogService, useValue: activityDialog },
                    { provide: ConnectionShareService, useValue: shares },
                    { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
                    { provide: MessageService, useValue: toasts },
                    { provide: FeaturesService, useValue: { isEnabled: (f: string) => !!flags[f] } },
                    { provide: AuthService, useValue: auth },
                    { provide: S3StateService, useValue: stateService },
                    { provide: MaintenanceResultStore, useValue: maintenanceStore },
                    MaintenanceService,
                    { provide: ConnectorRegistry, useValue: { for: () => connector } },
                    // Stubbed for the same reason as the outer TestBed: the real one
                    // reaches HostPermissions, a target-specific adapter with no provider
                    // here. This block builds its own providers, so it needs its own.
                    { provide: HostAccessService, useValue: spyObj<HostAccessService>('HostAccessService', ['release', 'releaseAfterEdit', 'releaseUnsaved']) },
                ],
            });
            TestBed.overrideComponent(S3ConnectionsComponent, {
                remove: { providers: [ConfirmationService] },
                add: { providers: [
                        { provide: DialogService, useValue: dialog },
                        { provide: ConfirmationService, useValue: confirmation },
                    ] },
            });
            fixture = TestBed.createComponent(S3ConnectionsComponent);
            component = fixture.componentInstance;
        });

        it('mentions the capped remainder straight off a real checkExposure run', fakeAsync(() => {
            const savedConnection = { connectionId: 'new-id', connectionName: 'New', type: ConnectionTypeEnum.cloud,
                accessKey: 'AK', secretKey: 'SK', serviceEndpoint: 'https://s3.example.com' } as S3Connection;
            listed([savedConnection]);
            const buckets = Array.from({ length: 30 }, (_, i) => `b${i}`);
            (connService.getBuckets as Mock).mockReturnValue(of(buckets));
            connector.checkExposure.mockImplementation((scope: {
                rootId: string;
            }) => of({
                bucket: scope.rootId,
                listing: scope.rootId === 'b0' ? 'public' as const : 'private' as const,
                objects: 'private' as const,
                checkedAt: '2026-09-21T00:00:00Z',
            }));
            component.createNewConnection();
            closes[0].next({ type: 's3', place: ConnectionTypeEnum.cloud });

            closes[1].next({ connectionId: 'new-id' });
            tick();

            expect(messages.showWarn).toHaveBeenCalledTimes(1);
            const message = vi.mocked(messages.showWarn).mock.lastCall[0] as string;
            expect(message).toContain('b0');
            // EXPOSURE_SAVE_LIMIT (25) of the connection's real 30 buckets.
            expect(message).toContain(`Checked ${EXPOSURE_SAVE_LIMIT} of 30 buckets`);
        }));
    });

});
