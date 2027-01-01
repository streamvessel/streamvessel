import type { Mock, MockedObject } from 'vitest';
import { ServerConfigState } from '../../../../service/server-config/server-config';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ServerConfigStateService } from '../../../../service/server-config/server-config-state.service';
import { configServing } from '../../../../service/server-config/server-features.testing';
import { EXPOSURE_BADGE } from '../../common/exposure-wording';
import { HttpErrorResponse } from '@angular/common/http';
import { By } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { Select, SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { NewBucketOffers } from '../../service/new-bucket-offers';
import { BucketSelectorComponent } from './bucket-selector.component';
import { ExplorerPanesService } from '../../service/explorer-panes.service';
import { ConnectionEditor } from '../s3-connections/connection-editor';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { S3StateService } from '../../service/s3-state.service';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { AnalyticsService } from '../../../../service/analytics.service';
import { OnboardingStateService } from '../../../../service/onboarding-state.service';
import { ActivationEvents } from '../../../../extension-points/activation-events';
import { HostAccessService } from '../../service/host-access.service';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { environment } from '../../../../../environments/environment';
import { EMPTY, Observable, of, Subject, throwError } from 'rxjs';
import { userFacing } from '../../../../service/user-facing-error';
import { ConnectionScope } from '../../common/connection-scope';
import { MessageService } from 'primeng/api';
import { Connection } from '../../service/dto/connection';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { fakeConnector, FAKE_CAPABILITIES } from '../../connectors/testing/fake-connector';
import { GitHubConnectDialogService } from '../github-connect/github-connect-dialog.service';
import { GitHubNotSignedIn } from '../../connectors/github/github-token.store';
import { FeaturesService } from '../../../../service/features.service';
import { MaintenanceResultStore } from '../../service/maintenance-result.store';
import { CreateBucketDialogService } from '../create-bucket/create-bucket-dialog.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('BucketSelectorComponent', () => {
    let component: BucketSelectorComponent;
    let fixture: ComponentFixture<BucketSelectorComponent>;
    let analyticsService: MockedObject<AnalyticsService>;
    let onboardingState: MockedObject<OnboardingStateService>;
    let activation: MockedObject<ActivationEvents>;
    let hostAccessSpy: MockedObject<HostAccessService>;
    let originalTarget: string;
    let originalGithub: typeof environment.github;
    let connector: MockedObject<Connector>;
    let registry: MockedObject<ConnectorRegistry>;
    let messageService: MockedObject<MessageService>;
    let githubDialog: MockedObject<GitHubConnectDialogService>;
    let githubCloses: Subject<unknown>[];
    let flags: Record<string, boolean>;

    beforeEach(() => {
        originalTarget = environment.target;
        originalGithub = environment.github;
        environment.github = { clientId: 'test-client', appSlug: 'test-app' };
        flags = Object.fromEntries(Object.entries(environment.features).map(([flag, state]) => [flag, state === 'on']));
        // Static, so it survives into the next spec file unless it is reset here.
        (BucketSelectorComponent as any).firstBucketNotified = false;
        analyticsService = spyObj<AnalyticsService>('AnalyticsService', [
            'trackExplorerConnectionSelected', 'trackExplorerBucketSelected', 'trackFirstBucketListed'
        ]);
        activation = spyObj<ActivationEvents>('ActivationEvents', ['emit']);
        onboardingState = spyObj<OnboardingStateService>('OnboardingStateService', ['isFirstBucketListed', 'markFirstBucketListed']);
        onboardingState.isFirstBucketListed.mockReturnValue(Promise.resolve(false));
        onboardingState.markFirstBucketListed.mockReturnValue(Promise.resolve());
        hostAccessSpy = spyObj<HostAccessService>('HostAccessService', ['ensureFor', 'isGranted', 'ensureOrigins', 'originsGranted']);
        hostAccessSpy.ensureFor.mockResolvedValue(true);
        hostAccessSpy.isGranted.mockResolvedValue(true);
        hostAccessSpy.ensureOrigins.mockResolvedValue(false);
        hostAccessSpy.originsGranted.mockResolvedValue(true);
        connector = fakeConnector();
        connector.listRoots.mockReturnValue(of([]));
        registry = spyObj<ConnectorRegistry>('ConnectorRegistry', ['for']);
        registry.for.mockReturnValue(connector);
        messageService = spyObj<MessageService>('MessageService', ['add']);
        githubDialog = spyObj<GitHubConnectDialogService>('GitHubConnectDialogService', ['open']);
        githubCloses = [];
        githubDialog.open.mockImplementation(() => {
            const answer = new Subject<unknown>();
            githubCloses.push(answer);
            return { onClose: answer } as any;
        });

        TestBed.configureTestingModule({
            declarations: [BucketSelectorComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ActivationEvents, useValue: activation },
                { provide: DynamicS3ConnectionService, useValue: {
                        listConnections: () => of({ connections: [], accountFailed: false }),
                        getConnection: () => of({ bucketPath: '' })
                    } },
                // Real service over an in-memory fake, so the stub can't
                // drift from the actual hydration/read behavior.
                S3StateService,
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: AnalyticsService, useValue: analyticsService },
                { provide: OnboardingStateService, useValue: onboardingState },
                { provide: HostAccessService, useValue: hostAccessSpy },
                { provide: ConnectorRegistry, useValue: registry },
                { provide: MessageService, useValue: messageService },
                { provide: GitHubConnectDialogService, useValue: githubDialog },
                { provide: CreateBucketDialogService, useValue: spyObj<CreateBucketDialogService>('CreateBucketDialogService', ['open']) },
                { provide: FeaturesService, useValue: { isEnabled: (f: string) => !!flags[f] } }
            ]
        });

        fixture = TestBed.createComponent(BucketSelectorComponent);
        component = fixture.componentInstance;
    });

    afterEach(() => {
        environment.target = originalTarget;
        environment.github = originalGithub;
    });

    // Every listing lands against the generation it was begun with; a spec that lists
    // directly begins one the way the picks do.
    const loadBucketsOf = (connectionId: string) => (component as any).loadBuckets(connectionId, undefined, (component as any).beginRootListing());

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('should track explorer_connection_selected on onConnectionSelect()', () => {
        void component.onConnectionSelect({ value: 'conn-1' } as any);
        expect(analyticsService.trackExplorerConnectionSelected).toHaveBeenCalled();
    });

    it('should track explorer_bucket_selected on onBucketSelect()', () => {
        component.onBucketSelect({ value: 'my-bucket' } as any);
        expect(analyticsService.trackExplorerBucketSelected).toHaveBeenCalled();
    });

    describe('first_bucket_listed gating', () => {
        it('does not fire in web (non-extension) mode even when buckets are present', async () => {
            environment.target = 'web';
            (component as any).notifyFirstBucketListed([{ name: 'b1' }]);
            // Flush microtasks so the OnboardingState promise chain (if reached) resolves.
            await Promise.resolve();
            expect(analyticsService.trackFirstBucketListed).not.toHaveBeenCalled();
            expect(onboardingState.isFirstBucketListed).not.toHaveBeenCalled();
        });

        it('fires once in extension mode when buckets are present and flag is unset', async () => {
            environment.target = 'extension';
            (component as any).notifyFirstBucketListed([{ name: 'b1' }]);
            await Promise.resolve();
            await Promise.resolve();
            expect(analyticsService.trackFirstBucketListed).toHaveBeenCalledTimes(1);
            expect(onboardingState.markFirstBucketListed).toHaveBeenCalled();
            // The activation gate has just opened, so whatever waits on it hears now
            // rather than at the next launch.
            expect(activation.emit).toHaveBeenCalledTimes(1);
            // The activation gate has just opened, so whatever waits on it hears now
            // rather than at the next launch.
            expect(activation.emit).toHaveBeenCalledWith('first-bucket-listed');
        });

        it('does not fire in extension mode when the flag is already set', async () => {
            environment.target = 'extension';
            onboardingState.isFirstBucketListed.mockReturnValue(Promise.resolve(true));
            (component as any).notifyFirstBucketListed([{ name: 'b1' }]);
            await Promise.resolve();
            await Promise.resolve();
            expect(analyticsService.trackFirstBucketListed).not.toHaveBeenCalled();
            expect(onboardingState.markFirstBucketListed).not.toHaveBeenCalled();
            expect(activation.emit).not.toHaveBeenCalled();
        });
    });

    describe('bucketSelect emission', () => {
        it('emits bucketSelect from onConnectionSelect() with cleared bucket', () => {
            let emitted: any;
            component.bucketSelect.subscribe(value => emitted = value);

            component.connection = 'conn-1';
            void component.onConnectionSelect({ value: 'conn-1' } as any);

            expect(emitted).toEqual(expect.objectContaining({ connectionId: 'conn-1', rootId: '' }));
        });

        it('emits bucketSelect from onBucketSelect()', () => {
            let emitted: any;
            component.bucketSelect.subscribe(value => emitted = value);

            component.connection = 'conn-1';
            component.bucket = 'my-bucket';
            component.onBucketSelect({ value: 'my-bucket' } as any);

            expect(emitted).toEqual(expect.objectContaining({ connectionId: 'conn-1', rootId: 'my-bucket' }));
        });

        it('emits bucketSelect from loadBuckets() auto-select path', () => {
            connector.listRoots.mockReturnValue(of(['b1', 'b2']));

            let emitted: any;
            component.bucketSelect.subscribe(value => emitted = value);

            component.connection = 'conn-1';
            loadBucketsOf('conn-1');

            expect(emitted).toEqual(expect.objectContaining({ connectionId: 'conn-1', rootId: 'b1' }));
        });
    });

    describe('switching root from the breadcrumb', () => {
        async function listed(names: string[], connectionId = 'conn-1'): Promise<void> {
            connector.listRoots.mockReturnValue(of(names));
            component.connection = connectionId;
            loadBucketsOf(connectionId);
            await new Promise(resolve => setTimeout(resolve));
        }

        it('offers a switch only where there is another bucket to switch to', async () => {
            await listed(['b1']);
            expect(component.switchRootLabel, 'one bucket').toBeNull();

            await listed(['b1', 'b2']);
            expect(component.switchRootLabel).toBe('Switch bucket');

            component.scoped = true;
            expect(component.switchRootLabel, 'scoped').toBeNull();
        });

        it('switches to the picked bucket, and does nothing for the current one', async () => {
            await listed(['b1', 'b2']);
            component.bucket = 'b1';
            const emitted: string[] = [];
            component.bucketSelect.subscribe(scope => emitted.push(scope.rootId));

            component.pickRoot('b1');
            component.pickRoot(null);
            expect(emitted).toEqual([]);

            component.pickRoot('b2');
            expect(component.bucket).toBe('b2');
            expect(emitted).toEqual(['b2']);
        });
    });

    describe('pinned folders (This PC)', () => {
        async function listed(names: string[]): Promise<void> {
            connector.listRoots.mockReturnValue(of(names));
            connector.pinFolder = vi.fn();
            connector.unpinRoot = vi.fn();
            connector.isPinnedRoot = vi.fn((rootId: string) => rootId.startsWith('pin-'));
            component.connection = 'this-pc';
            loadBucketsOf('this-pc');
            await new Promise(resolve => setTimeout(resolve));
        }

        it('marks a pin among the roots, and offers Add a folder… only where the connector pins', async () => {
            expect(component.canPinFolder, 'no connection').toBe(false);
            await listed(['home', 'drive-c', 'pin-abcdefghij']);
            expect(component.buckets.map(option => !!option.pinned)).toEqual([false, false, true]);
            expect(component.canPinFolder).toBe(true);

            delete connector.pinFolder;
            expect(component.canPinFolder, 'a connector that pins nothing').toBe(false);
        });

        it('hands the folder tree its roots as places, the same list until the roots change', async () => {
            await listed(['home', 'drive-c']);
            expect(component.folderPlaces, 'roots that are buckets').toBeNull();

            (component as any).connector = 'disk';
            (component as any).loadBuckets('this-pc', 'disk', (component as any).beginRootListing());
            await new Promise(resolve => setTimeout(resolve));
            const places = component.folderPlaces;
            expect(places).toEqual([{ rootId: 'home', label: 'Home' }, { rootId: 'drive-c', label: 'Drive C:' }]);
            expect(component.folderPlaces).toBe(places);

            connector.pinFolder.mockReturnValue(of('pin-abcdefghij'));
            component.pinFolder();
            expect(component.folderPlaces).not.toBe(places);
            expect(component.folderPlaces!.map(place => place.rootId)).toEqual(['home', 'drive-c', 'pin-abcdefghij']);
        });

        it('opens a folder just pinned, after the other roots, and lists nothing when cancelled', async () => {
            await listed(['home', 'drive-c']);
            const emitted: string[] = [];
            component.bucketSelect.subscribe(scope => emitted.push(scope.rootId));

            connector.pinFolder.mockReturnValue(of(undefined));
            component.pinFolder();
            expect(component.buckets.map(option => option.name)).toEqual(['home', 'drive-c']);

            connector.pinFolder.mockReturnValue(of('pin-abcdefghij'));
            component.pinFolder();
            expect(component.buckets.map(option => option.name)).toEqual(['home', 'drive-c', 'pin-abcdefghij']);
            expect(component.buckets[2].pinned).toBe(true);
            expect(component.bucket).toBe('pin-abcdefghij');
            expect(emitted).toEqual(['pin-abcdefghij']);
        });

        it('unpins a row without picking it, moving a pane on it to the first root', async () => {
            await listed(['home', 'pin-abcdefghij']);
            component.bucket = 'pin-abcdefghij';
            const emitted: string[] = [];
            component.bucketSelect.subscribe(scope => emitted.push(scope.rootId));
            connector.unpinRoot.mockReturnValue(of(undefined));
            const click = new MouseEvent('click');
            const stopped = vi.spyOn(click, 'stopPropagation');

            component.unpin({ name: 'pin-abcdefghij' }, click);
            expect(stopped).toHaveBeenCalled();
            expect(connector.unpinRoot).toHaveBeenCalledWith('this-pc', 'pin-abcdefghij');
            expect(component.buckets.map(option => option.name)).toEqual(['home']);
            expect(emitted).toEqual(['home']);
        });

        it('takes an unpinned folder out of the other pane too, which moves off it', async () => {
            await listed(['home', 'pin-abcdefghij']);
            const other = TestBed.createComponent(BucketSelectorComponent).componentInstance;
            other.connection = 'this-pc';
            (other as any).loadBuckets('this-pc', undefined, (other as any).beginRootListing());
            await new Promise(resolve => setTimeout(resolve));
            other.bucket = 'pin-abcdefghij';
            const emitted: string[] = [];
            other.bucketSelect.subscribe(scope => emitted.push(scope.rootId));
            connector.unpinRoot.mockReturnValue(of(undefined));

            component.unpin({ name: 'pin-abcdefghij' }, new MouseEvent('click'));
            expect(other.buckets.map(option => option.name)).toEqual(['home']);
            expect(emitted).toEqual(['home']);

            connector.pinFolder.mockReturnValue(of('pin-klmnopqrst'));
            component.pinFolder();
            expect(other.buckets.map(option => option.name)).toEqual(['home', 'pin-klmnopqrst']);
            expect(other.bucket, 'the other pane stays where it is').toBe('home');
        });

        it('says why a pin failed, in the disk\'s words', async () => {
            await listed(['home']);
            connector.pinFolder.mockReturnValue(throwError(() => userFacing(new Error('At most 50 folders can be pinned.'))));
            component.pinFolder();
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
                severity: 'error', summary: 'Could not add the folder', detail: 'At most 50 folders can be pinned.',
            }));
        });
    });

    describe('exposure badges', () => {
        const seedExposure = () => TestBed.inject(MaintenanceResultStore).setExposure('conn-1', {
            checkedAt: '2026-10-01T00:00:00Z', publicBuckets: ['b1'], checked: 2, unknown: 0,
            verdicts: { b1: 'public', b2: 'private' },
        });

        it('marks each bucket with its stored exposure reading', async () => {
            flags['MAINTENANCE'] = true;
            await seedExposure();
            connector.listRoots.mockReturnValue(of(['b1', 'b2', 'b3']));

            component.connection = 'conn-1';
            loadBucketsOf('conn-1');
            await new Promise(resolve => setTimeout(resolve));

            expect(component.buckets).toEqual([
                { name: 'b1', exposure: 'public' }, { name: 'b2', exposure: 'private' }, { name: 'b3', exposure: undefined },
            ]);
            expect(component.selectedBucketOption?.exposure).toBe('public');
        });

        it('reads an older record that only knows the public buckets', async () => {
            flags['MAINTENANCE'] = true;
            await TestBed.inject(MaintenanceResultStore).setExposure('conn-1', {
                checkedAt: '2026-10-01T00:00:00Z', publicBuckets: ['b2'], checked: 2, unknown: 0,
            });
            connector.listRoots.mockReturnValue(of(['b1', 'b2']));

            component.connection = 'conn-1';
            loadBucketsOf('conn-1');
            await new Promise(resolve => setTimeout(resolve));

            expect(component.buckets.map(b => b.exposure)).toEqual([undefined, 'public']);
        });

        it('badges the chip only for a public bucket, beside it rather than inside', async () => {
            flags['MAINTENANCE'] = true;
            await seedExposure();
            connector.listRoots.mockReturnValue(of(['b1', 'b2', 'b3']));
            component.compact = true;
            component.connection = 'conn-1';
            loadBucketsOf('conn-1');
            await new Promise(resolve => setTimeout(resolve));

            for (const [bucket, shown] of [['b1', true], ['b2', false], ['b3', false]] as const) {
                component.bucket = bucket;
                fixture.detectChanges();
                const badge = fixture.nativeElement.querySelector('[data-testid="bucket-exposure-badge"]') as HTMLElement | null;
                expect(!!badge, bucket).toBe(shown);
                expect(component.chipBadge, bucket).toBe(shown ? EXPOSURE_BADGE.public : null);
                if (badge) {
                    expect(badge.closest('[data-testid="storage-chip"]'), 'outside the chip').toBeNull();
                    expect(badge.getAttribute('aria-label')).toBe(EXPOSURE_BADGE.public.tooltip);
                }
            }
        });

        it('badges nothing while Maintenance is off', async () => {
            flags['MAINTENANCE'] = false;
            await seedExposure();
            connector.listRoots.mockReturnValue(of(['b1', 'b2']));

            component.connection = 'conn-1';
            loadBucketsOf('conn-1');
            await new Promise(resolve => setTimeout(resolve));

            expect(component.buckets).toEqual([{ name: 'b1' }, { name: 'b2' }]);
        });
    });

    /**
     * The scope's `permission` is the floor under every gate that resolves nothing of its
     * own — the folder-tree root node and the `..` row bind `connectionPermission` and
     * nothing else, and `canWrite(undefined)` is true. A read-only connector that stamps
     * only its rows therefore offers Upload, New folder and a drop target on exactly the
     * rows no listing stamps, which is what this floor closes.
     */
    describe('the connection ceiling', () => {
        const readOnly = { ...FAKE_CAPABILITIES, write: false };

        const pick = (caps: typeof FAKE_CAPABILITIES, connection: Partial<Connection>) => {
            connector.capabilities.mockReturnValue(caps);
            component.connections = [{ connectionId: 'conn-1', connectionName: 'c', ...connection } as Connection];
            let emitted: ConnectionScope | undefined;
            component.bucketSelect.subscribe(value => emitted = value);
            component.connection = 'conn-1';
            void component.onConnectionSelect({ value: 'conn-1' } as any);
            return emitted;
        };

        it('floors a connector that cannot write to NONE', () => {
            expect(pick(readOnly, {})!.permission).toBe('NONE');
        });

        it('floors it even when the record claims a higher level', () => {
            expect(pick(readOnly, { permission: 'FULL' })!.permission).toBe('NONE');
        });

        it('leaves a writing connector alone, so an unrestricted connection stays unrestricted', () => {
            expect(pick(FAKE_CAPABILITIES, {})!.permission).toBeUndefined();
        });

        it('leaves a writing connector alone, so a shared connection keeps the level it was given', () => {
            expect(pick(FAKE_CAPABILITIES, { permission: 'READ' })!.permission).toBe('READ');
        });
    });

    describe('hydration gating', () => {
        const conn: S3Connection = {
            connectionId: 'c1', connectionName: 'C1', accessKey: 'a', secretKey: 's',
            serviceEndpoint: 'https://s3.wasabisys.com',
        };

        it('ngOnInit defers state reads until S3StateService is hydrated', async () => {
            let resolveReady: () => void;
            const stateService = TestBed.inject(S3StateService) as any;
            stateService.whenReady = () => new Promise<void>(resolve => resolveReady = resolve);
            const getCurrentConnection = vi.fn().mockReturnValue(null);
            stateService.getCurrentConnection = getCurrentConnection;
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.listConnections = () => of({ connections: [conn], accountFailed: false });

            component.ngOnInit();
            await new Promise(resolve => setTimeout(resolve));
            expect(getCurrentConnection).not.toHaveBeenCalled();

            resolveReady!();
            await new Promise(resolve => setTimeout(resolve));
            expect(getCurrentConnection).toHaveBeenCalled();
        });
    });

    describe('host-access gating', () => {
        const sampleConn: S3Connection = {
            connectionId: 'c1', connectionName: 'C1', accessKey: 'a', secretKey: 's',
            serviceEndpoint: 'https://s3.wasabisys.com',
        };

        it('does not load buckets when access is denied', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(false);
            component.connections = [sampleConn];
            connector.listRoots.mockReturnValue(of([]));
            await component.onConnectionSelect({ value: 'c1' } as any);
            expect(hostAccessSpy.ensureFor).toHaveBeenCalledWith(sampleConn);
            expect(connector.listRoots).not.toHaveBeenCalled();
            expect(component.needsAccessConnectionId).toBe('c1');
        });

        /**
         * WebDAV is the one connector whose host is the user's own server, and the grant for it
         * is taken in the connect dialog. A record imported from another device, or a
         * permission revoked from chrome://extensions, leaves a connection whose client refuses
         * to build — and whose only message is "Allow access to ... and try again", with no
         * button to do it with unless this gate knows about it.
         */
        describe('a WebDAV connection whose host is not granted', () => {
            const webdav = {
                connectionId: 'w1', connectionName: 'NAS', connector: 'webdav' as const,
                baseUrl: 'https://nas.example.com/remote.php/dav/files/alice',
                username: 'alice', provider: 'nextcloud' as const,
            };

            beforeEach(() => {
                hostAccessSpy.originsGranted.mockResolvedValue(false);
                component.connections = [webdav as any];
            });

            it('offers the inline affordance rather than listing into a failure', async () => {
                await component.onConnectionSelect({ value: 'w1' } as any);

                expect(component.needsAccessConnectionId).toBe('w1');
                expect(connector.listRoots).not.toHaveBeenCalled();
            });

            it('asks for the server host alone, with no port and no subdomain wildcard', async () => {
                await component.grantAccess('w1');

                expect(hostAccessSpy.ensureOrigins)
                    .toHaveBeenCalledWith('nas.example.com', ['https://nas.example.com/*'], expect.any(String));
            });

            // The whole round trip, because the affordance is only worth having if the button
            // on it clears the state that raised it.
            it('clears the affordance and loads the connection once the grant is given', async () => {
                await component.onConnectionSelect({ value: 'w1' } as any);
                expect(component.needsAccessConnectionId).toBe('w1');

                hostAccessSpy.ensureOrigins.mockResolvedValue(true);
                hostAccessSpy.originsGranted.mockResolvedValue(true);
                await component.grantAccess('w1');

                expect(component.needsAccessConnectionId).toBeNull();
                expect(connector.listRoots).toHaveBeenCalled();
            });
        });

        // The ungranted host returns before the listing runs, and a scoped S3 root does
        // too. A notice cleared only inside the listing outlives the connection it named,
        // and then offers to sign in one that is not selected.
        it('drops a sign-in notice even when the pick never reaches a listing', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(false);
            component.connections = [sampleConn];
            component.needsSignInConnectionId = 'g1';

            await component.onConnectionSelect({ value: 'c1' } as any);

            expect(component.needsSignInConnectionId).toBeNull();
        });

        // 'drive', not 's3': 's3' is DEFAULT_CONNECTOR, so a loadBuckets that hardcoded
        // it or ignored its argument would pass. fakeRegistry ignores what it is asked
        // for, so observing that needs a spy. Both stubs carry it: objectContaining fails on
        // undefined even when the component is correct.
        it('asks the registry for the connector on the connection', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.getConnection = () => of({ connectionId: 'c1', connector: 'drive', bucketPath: '' });
            component.connections = [{ ...sampleConn, connector: 'drive' } as any];
            connector.listRoots.mockReturnValue(of(['b1', 'b2']));

            await component.onConnectionSelect({ value: 'c1' } as any);

            expect(registry.for).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'c1', connector: 'drive' }));
            expect(component.buckets.map(b => b.name)).toEqual(['b1', 'b2']);
        });

        it('loads buckets when access is granted', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            connector.listRoots.mockReturnValue(of(['b1']));
            await component.onConnectionSelect({ value: 'c1' } as any);
            expect(connector.listRoots).toHaveBeenCalledWith('c1');
            expect(component.needsAccessConnectionId).toBeNull();
        });

        // Keys limited to one bucket may open it but never list buckets.
        it('offers to open a bucket by name when the keys may not list them', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            connector.listRoots.mockReturnValue(throwError(() => new HttpErrorResponse({
                status: 403, error: { fieldErrors: [{ errorCode: 'AccessDenied' }] },
            })));
            component.connection = 'c1';
            let emitted: any;
            component.bucketSelect.subscribe(value => emitted = value);

            await component.onConnectionSelect({ value: 'c1' } as any);

            const failure = TestBed.inject(NewBucketOffers).failure('c1')!;
            expect(failure.problem.title).toBe('Could not load buckets');
            expect(failure.problem.detail).toContain("These keys can't list buckets");
            failure.openByName!('photos');
            expect(component.bucket).toBe('photos');
            expect(component.buckets.map(b => b.name)).toEqual(['photos']);
            expect(emitted).toEqual(expect.objectContaining({ connectionId: 'c1', rootId: 'photos' }));
        });

        it('offers the bucket last opened, without opening it, when the keys still may not list them', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            component.connection = 'c1';
            TestBed.inject(S3StateService).saveBucket('c1', 'photos');
            connector.listRoots.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 403 })));
            let emitted: any;
            component.bucketSelect.subscribe(value => emitted = value);

            await component.onConnectionSelect({ value: 'c1' } as any);

            expect(TestBed.inject(NewBucketOffers).failure('c1')!.suggestedName).toBe('photos');
            expect(component.bucket).toBe('');
            expect(emitted).toEqual(expect.objectContaining({ connectionId: 'c1', rootId: '' }));
        });

        it('offers a name only where the roots are buckets', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.getConnection = () => of({ connectionId: 'c1', connector: 'drive', bucketPath: '' });
            component.connections = [{ ...sampleConn, connector: 'drive' } as any];
            connector.listRoots.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 403 })));

            await component.onConnectionSelect({ value: 'c1' } as any);

            const failure = TestBed.inject(NewBucketOffers).failure('c1')!;
            expect(failure.problem.title).toBe('Could not load folders');
            expect(failure.openByName).toBeUndefined();
        });

        it('names what failed to load whatever the cause, and only offers a name for a refusal', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            connector.listRoots.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 0 })));

            await component.onConnectionSelect({ value: 'c1' } as any);

            const failure = TestBed.inject(NewBucketOffers).failure('c1')!;
            expect(failure.problem.cause).toBe('network');
            expect(failure.problem.title).toBe('Could not load buckets');
            expect(failure.openByName).toBeUndefined();
        });

        // A federated connection's refusal is its own message; "Could not load buckets" would
        // lose "Your access was removed" and leave its detail reading on from nothing.
        it('keeps a federated refusal\'s own title', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            connector.listRoots.mockReturnValue(throwError(() => new HttpErrorResponse({
                status: 403, error: { errorCode: 'FederatedAccessRevoked', fieldErrors: [{ field: 'connection', errorCode: 'FederatedAccessRevoked' }] },
            })));

            await component.onConnectionSelect({ value: 'c1' } as any);

            const failure = TestBed.inject(NewBucketOffers).failure('c1')!;
            expect(failure.problem.title).toBe('Your access was removed');
            expect(failure.openByName).toBeUndefined();
            expect(failure.edit).toBeUndefined();
        });

        // A missing policy keeps its own words too, with nothing to edit and no bucket to name.
        it('keeps a missing provider policy\'s own title', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            connector.listRoots.mockReturnValue(throwError(() => new HttpErrorResponse({
                status: 403, error: { errorCode: 'ProviderPolicyMissing', fieldErrors: [{ field: 'connection', errorCode: 'ProviderPolicyMissing' }] },
            })));

            await component.onConnectionSelect({ value: 'c1' } as any);

            const failure = TestBed.inject(NewBucketOffers).failure('c1')!;
            expect(failure.problem.cause).toBe('policy-missing');
            expect(failure.problem.title).toBe('No storage assigned to you yet');
            expect(failure.openByName).toBeUndefined();
            expect(failure.edit).toBeUndefined();
        });

        it('keeps a refused provider lookup\'s own title', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            connector.listRoots.mockReturnValue(throwError(() => new HttpErrorResponse({
                status: 403, error: { errorCode: 'ProviderLookupRefused', fieldErrors: [{ field: null, errorCode: 'ProviderLookupRefused' }] },
            })));

            await component.onConnectionSelect({ value: 'c1' } as any);

            const failure = TestBed.inject(NewBucketOffers).failure('c1')!;
            expect(failure.problem.cause).toBe('provider-setup');
            expect(failure.problem.title).toBe('Your storage provider\'s setup is blocking access');
            expect(failure.openByName).toBeUndefined();
            expect(failure.edit).toBeUndefined();
        });

        it('offers to edit the connection where that can fix the failed bucket list', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            const editor = vi.spyOn(TestBed.inject(ConnectionEditor), 'edit').mockImplementation(() => undefined);
            connector.listRoots.mockReturnValue(throwError(() => new HttpErrorResponse({
                status: 422, error: { fieldErrors: [{ field: 'accessKey', errorCode: 'InvalidAccessKeyId' }] },
            })));

            await component.onConnectionSelect({ value: 'c1' } as any);

            const failure = TestBed.inject(NewBucketOffers).failure('c1')!;
            expect(failure.problem.cause).toBe('credentials');
            failure.edit!();
            expect(editor).toHaveBeenCalledWith('c1');
        });

        it('offers no edit where the connection holds no fix (a network failure, a policy refusal)', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            for (const error of [new HttpErrorResponse({ status: 0 }), new HttpErrorResponse({ status: 429 })]) {
                connector.listRoots.mockReturnValue(throwError(() => error));
                await component.onConnectionSelect({ value: 'c1' } as any);
                expect(TestBed.inject(NewBucketOffers).failure('c1')!.edit, `${error.status}`).toBeUndefined();
            }
        });

        it('offers to edit the bucket path where the keys may not list buckets', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            connector.listRoots.mockReturnValue(throwError(() => new HttpErrorResponse({
                status: 403, error: { fieldErrors: [{ errorCode: 'AccessDenied' }] },
            })));

            await component.onConnectionSelect({ value: 'c1' } as any);

            const failure = TestBed.inject(NewBucketOffers).failure('c1')!;
            expect(failure.problem.detail).toContain('set its bucket path');
            expect(failure.edit).toBeDefined();
        });

        it('offers no edit on a connection shared with you', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.getConnection = () => of({ connectionId: 'c1', bucketPath: '', owned: false });
            component.connections = [{ ...sampleConn, owned: false } as any];
            connector.listRoots.mockReturnValue(throwError(() => new HttpErrorResponse({
                status: 403, error: { fieldErrors: [{ field: 'roleArn', errorCode: 'AssumeRoleDenied' }] },
            })));

            await component.onConnectionSelect({ value: 'c1' } as any);

            expect(TestBed.inject(NewBucketOffers).failure('c1')!.edit).toBeUndefined();
        });

        it('gates an account connection too, and offers the grant when it is missing', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(false);
            const account = { ...sampleConn, type: ConnectionTypeEnum.cloud };
            component.connections = [account];
            connector.listRoots.mockReturnValue(of(['b1']));

            await component.onConnectionSelect({ value: 'c1' } as any);

            expect(hostAccessSpy.ensureFor).toHaveBeenCalledWith(account);
            expect(connector.listRoots).not.toHaveBeenCalled();
            expect(component.needsAccessConnectionId).toBe('c1');
        });

        it('grantAccess() loads buckets and clears the flag when granted', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(true);
            component.connections = [sampleConn];
            component.needsAccessConnectionId = 'c1';
            connector.listRoots.mockReturnValue(of(['b1']));
            await component.grantAccess('c1');
            expect(connector.listRoots).toHaveBeenCalledWith('c1');
            expect(component.needsAccessConnectionId).toBeNull();
        });

        it('grantAccess() does nothing when access is still denied', async () => {
            hostAccessSpy.ensureFor.mockResolvedValue(false);
            component.connections = [sampleConn];
            component.needsAccessConnectionId = 'c1';
            connector.listRoots.mockReturnValue(of([]));
            await component.grantAccess('c1');
            expect(connector.listRoots).not.toHaveBeenCalled();
            expect(component.needsAccessConnectionId).toBe('c1');
        });

        it('ngOnInit auto-load shows the affordance when access is not granted', async () => {
            hostAccessSpy.isGranted.mockResolvedValue(false);
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.listConnections = () => of({ connections: [sampleConn], accountFailed: false });
            component.connectionId = 'c1';
            connector.listRoots.mockReturnValue(of([]));
            component.ngOnInit();
            await new Promise(resolve => setTimeout(resolve));
            expect(connector.listRoots).not.toHaveBeenCalled();
            expect(component.needsAccessConnectionId).toBe('c1');
        });

        it('leaves a Zoom or Webex connection the server switched off out of the connection list', async () => {
            TestBed.inject(ServerConfigStateService).set(configServing({ zoom: { personal: false, company: false } }));
            const zoom = { connectionId: 'z1', connectionName: 'Team Zoom', connector: 'zoom', type: 'cloud' } as unknown as Connection;
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.listConnections = () => of({ connections: [sampleConn, zoom], accountFailed: false });
            connector.listRoots.mockReturnValue(of([]));
            component.ngOnInit();
            await new Promise(resolve => setTimeout(resolve));

            expect(component.connections.map(c => c.connectionId)).toEqual([sampleConn.connectionId]);
        });

        it('ngOnInit does not crash when the saved connection no longer exists', async () => {
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.listConnections = () => of({ connections: [sampleConn], accountFailed: false });
            const stateService = TestBed.inject(S3StateService) as any;
            stateService.getCurrentConnection = () => 'deleted-id';
            connector.listRoots.mockReturnValue(of([]));
            expect(() => component.ngOnInit()).not.toThrow();
            await new Promise(resolve => setTimeout(resolve));
            expect(connector.listRoots).not.toHaveBeenCalled();
        });

        describe('panes open on connections the listing no longer holds', () => {
            let panes: MockedObject<ExplorerPanesService>;
            let forgetConnectionState: Mock;

            const run = async (listing: object) => {
                const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
                dynamicService.listConnections = () => of({ connections: [sampleConn], ...listing });
                component.ngOnInit();
                await new Promise(resolve => setTimeout(resolve));
            };

            beforeEach(() => {
                panes = spyObj<ExplorerPanesService>('ExplorerPanesService', ['connectionIds', 'forgetConnection', 'reviveConnection']);
                panes.connectionIds.mockReturnValue(['deleted-id']);
                panes.forgetConnection.mockReturnValue(true);
                (panes as any).connectionForgotten$ = EMPTY;
                (component as any).panes = panes;
                forgetConnectionState = vi.fn();
                (TestBed.inject(DynamicS3ConnectionService) as any).forgetConnectionState = forgetConnectionState;
                component.connectionId = 'deleted-id';
            });

            it('forgets one as a delete on this device would, and says so once', async () => {
                await run({ accountFailed: false });

                expect(panes.forgetConnection).toHaveBeenCalledTimes(1);

                expect(panes.forgetConnection).toHaveBeenCalledWith('deleted-id');
                expect(forgetConnectionState).toHaveBeenCalledTimes(1);
                expect(forgetConnectionState).toHaveBeenCalledWith('deleted-id');
                expect(messageService.add).toHaveBeenCalledTimes(1);
                expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
                    severity: 'info', summary: 'Connection no longer available',
                }));
                expect(connector.listRoots).not.toHaveBeenCalled();
            });

            it('empties a pane on a connection the server switched off, but keeps its stored state', async () => {
                TestBed.inject(ServerConfigStateService).set(configServing({ zoom: { personal: false, company: false } }));
                const zoom = { connectionId: 'deleted-id', connectionName: 'Team Zoom', connector: 'zoom', type: 'cloud' };

                await run({ connections: [sampleConn, zoom], accountFailed: false });

                expect(panes.forgetConnection).toHaveBeenCalledTimes(1);

                expect(panes.forgetConnection).toHaveBeenCalledWith('deleted-id');
                expect(forgetConnectionState).not.toHaveBeenCalled();
                expect(connector.listRoots).not.toHaveBeenCalled();
            });

            it('applies a server answer that arrives after the listing', async () => {
                const zoom = { connectionId: 'deleted-id', connectionName: 'Team Zoom', connector: 'zoom', type: 'cloud' };
                await run({ connections: [sampleConn, zoom], accountFailed: false });
                expect(panes.forgetConnection).not.toHaveBeenCalled();

                TestBed.inject(ServerConfigStateService).set(configServing({ zoom: { personal: false, company: false } }));

                expect(component.connections.map(c => c.connectionId)).toEqual([sampleConn.connectionId]);
                expect(panes.forgetConnection).toHaveBeenCalledTimes(1);
                expect(panes.forgetConnection).toHaveBeenCalledWith('deleted-id');
                expect(forgetConnectionState).not.toHaveBeenCalled();
                expect(messageService.add).toHaveBeenCalledTimes(1);
                expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Turned off on this server' }));
            });

            it('sends the open place again when the server changes who may share it', async () => {
                const owned = { ...sampleConn, connectionId: 'k1', type: 'cloud', owned: true };
                const store = TestBed.inject(ServerConfigStateService);
                store.set(configServing({ sharing: false }));
                panes.connectionIds.mockReturnValue([]);
                await run({ connections: [owned], accountFailed: false });
                component.connection = 'k1';
                component.bucket = 'media';
                const emitted: any[] = [];
                component.bucketSelect.subscribe(scope => emitted.push(scope));

                store.set(configServing({ sharing: true }));

                expect(emitted.at(-1)).toEqual(expect.objectContaining({ connectionId: 'k1', rootId: 'media', canManageAccess: true }));
            });

            // A kept answer may be stale: it leaves the connection out of the list, but only this
            // session's answer closes what is open.
            it('closes no pane on a kept answer, and does once the fresh one agrees', async () => {
                const zoom = { connectionId: 'deleted-id', connectionName: 'Team Zoom', connector: 'zoom', type: 'cloud' };
                const off = configServing({ zoom: { personal: false, company: false } });
                const store = TestBed.inject(ServerConfigStateService);
                store.set({ ...off, fresh: false } as ServerConfigState);

                await run({ connections: [sampleConn, zoom], accountFailed: false });

                expect(component.connections.map(c => c.connectionId)).toEqual([sampleConn.connectionId]);
                expect(panes.forgetConnection).not.toHaveBeenCalled();

                store.set(off);
                expect(panes.forgetConnection).toHaveBeenCalledTimes(1);
                expect(panes.forgetConnection).toHaveBeenCalledWith('deleted-id');
            });

            // A hidden pane has no selector of its own, so the one on screen checks it too.
            it('forgets every pane\'s missing connection, not only its own, in one message', async () => {
                component.connectionId = 'c1';
                panes.connectionIds.mockReturnValue(['c1', 'hidden-gone', 'other-gone']);

                await run({ accountFailed: false });

                expect(vi.mocked(panes.forgetConnection).mock.calls).toEqual([['hidden-gone'], ['other-gone']]);
                expect(vi.mocked(forgetConnectionState).mock.calls).toEqual([['hidden-gone'], ['other-gone']]);
                expect(messageService.add).toHaveBeenCalledTimes(1);
                expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
                    summary: 'Connections no longer available',
                }));
                expect(panes.reviveConnection).toHaveBeenCalledTimes(1);
                expect(panes.reviveConnection).toHaveBeenCalledWith('c1');
            });

            it('checks the panes open when the listing began, not one opened while it was out', async () => {
                const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
                const listing$ = new Subject<any>();
                dynamicService.listConnections = () => listing$;
                panes.connectionIds.mockReturnValue([]);

                component.ngOnInit();
                panes.connectionIds.mockReturnValue(['opened-meanwhile']);
                listing$.next({ connections: [sampleConn], accountFailed: false });
                listing$.complete();
                await new Promise(resolve => setTimeout(resolve));

                expect(panes.forgetConnection).not.toHaveBeenCalled();
            });

            it('leaves it all to the selector of another pane that already cleared it', async () => {
                panes.forgetConnection.mockReturnValue(false);

                await run({ accountFailed: false });

                expect(forgetConnectionState).not.toHaveBeenCalled();
                expect(messageService.add).not.toHaveBeenCalled();
            });

            it('still forgets the stored state where there are no panes to clear', async () => {
                (component as any).panes = null;

                await run({ accountFailed: false });

                expect(forgetConnectionState).toHaveBeenCalledTimes(1);

                expect(forgetConnectionState).toHaveBeenCalledWith('deleted-id');
                expect(messageService.add).not.toHaveBeenCalled();
            });

            for (const [why, listing] of [
                ['the account could not be read', { accountFailed: true }],
                ['the account was not asked', { accountFailed: false, accountNotAsked: true }],
            ] as const) {
                it(`keeps it while ${why}`, async () => {
                    await run(listing);

                    expect(panes.forgetConnection).not.toHaveBeenCalled();
                    expect(forgetConnectionState).not.toHaveBeenCalled();
                });
            }

            it('forgets nothing when only the last-used fallback is stale', async () => {
                component.connectionId = null;
                panes.connectionIds.mockReturnValue([]);
                (TestBed.inject(S3StateService) as any).getCurrentConnection = () => 'deleted-id';

                await run({ accountFailed: false });

                expect(panes.forgetConnection).not.toHaveBeenCalled();
                expect(forgetConnectionState).not.toHaveBeenCalled();
            });

            // Another pane's selector forgot it: the buckets offered here belong to nothing.
            it('drops the connection it shows when another selector forgets it', async () => {
                const forgotten = new Subject<string>();
                (panes as any).connectionForgotten$ = forgotten;
                component.connectionId = 'c1';
                panes.connectionIds.mockReturnValue(['c1']);
                await run({ accountFailed: false });
                component.buckets = [{ name: 'b1' }];
                component.bucket = 'b1';

                forgotten.next('other');
                expect(component.connection).toBe('c1');
                forgotten.next('c1');

                expect(component.connection).toBeNull();
                expect(component.bucket).toBe('');
                expect(component.buckets).toEqual([]);
                expect(component.connections.map(c => c.connectionId)).not.toContain('c1');
            });

            // A share granted again keeps its id: picking it must let its pane be saved again.
            it('revives a connection picked from the list', async () => {
                component.connections = [sampleConn];
                (component as any).connection = 'c1';

                await component.onConnectionSelect({ value: 'c1' } as any);

                expect(panes.reviveConnection).toHaveBeenCalledWith('c1');
            });
        });
    });

    const stubConnection = (connection: any) => {
        const service = TestBed.inject(DynamicS3ConnectionService) as any;
        service.getConnection = () => of(connection);
    };

    it('carries the access level from a scoped connection into the descriptor', () => new Promise<void>(resolve => {
        stubConnection({ connectionId: 'c1', bucketPath: 'media/team/', owned: false, permission: 'READ' });
        component.bucketSelect.subscribe(sd => {
            expect(sd).toEqual(expect.objectContaining({ connectionId: 'c1', rootId: 'media', rootPrefix: 'team/', permission: 'READ', canManageAccess: false }));
            resolve();
        });
        component['resolveConnectionThenLoad']('c1', component['beginRootListing']());
    }));

    it('opens an account\'s Azure connection on the folder it is limited to', () => new Promise<void>(resolve => {
        const azure = { connectionId: 'c1', connector: 'azure', type: 'cloud', container: 'logs', bucketPath: 'logs/team/' };
        component.connections = [azure as any];
        stubConnection(azure);
        component.bucketSelect.subscribe(sd => {
            expect(sd).toEqual(expect.objectContaining({ connector: 'azure', rootId: 'logs', rootPrefix: 'team/' }));
            resolve();
        });
        component['resolveConnectionThenLoad']('c1', component['beginRootListing']());
    }));

    it('marks an owned connection manageable', () => new Promise<void>(resolve => {
        stubConnection({ connectionId: 'c1', bucketPath: 'media/team/', owned: true, permission: 'FULL', type: 'cloud' });
        component.bucketSelect.subscribe(sd => {
            expect(sd.canManageAccess).toBe(true);
            resolve();
        });
        component['resolveConnectionThenLoad']('c1', component['beginRootListing']());
    }));

    it('marks an owned Azure connection on the account manageable, and one shared with you not', () => {
        const seen: boolean[] = [];
        component.bucketSelect.subscribe(sd => seen.push(sd.canManageAccess));
        for (const owned of [true, false]) {
            stubConnection({ connectionId: 'c1', connector: 'azure', type: 'cloud', owned, bucketPath: 'logs/' });
            component['resolveConnectionThenLoad']('c1', component['beginRootListing']());
        }
        expect(seen).toEqual([true, false]);
    });

    // A grant is a record on the account; a device connection has none, whatever it carries.
    it('never marks a connection stored on this device manageable', () => new Promise<void>(resolve => {
        stubConnection({ connectionId: 'c1', bucketPath: 'media/team/', owned: true, type: 'local' });
        component.bucketSelect.subscribe(sd => {
            expect(sd.canManageAccess).toBe(false);
            resolve();
        });
        component['resolveConnectionThenLoad']('c1', component['beginRootListing']());
    }));

    it('leaves the level unset for a local connection, so nothing is restricted', () => new Promise<void>(resolve => {
        stubConnection({ connectionId: 'c1', bucketPath: 'media/team/' });
        component.bucketSelect.subscribe(sd => {
            expect(sd.permission).toBeUndefined();
            expect(sd.canManageAccess).toBe(false);
            resolve();
        });
        component['resolveConnectionThenLoad']('c1', component['beginRootListing']());
    }));

    it('lets the owner fix a scoped bucket by editing the connection, and nobody else', () => new Promise<void>(resolve => {
        stubConnection({ connectionId: 'c1', bucketPath: 'media/team/', owned: true, type: 'cloud' });
        const seen: boolean[] = [];
        component.bucketSelect.subscribe(sd => {
            seen.push(!!sd.editableScope);
            if (seen.length === 2) {
                expect(seen).toEqual([true, false]);
                resolve();
            }
        });
        component['resolveConnectionThenLoad']('c1', component['beginRootListing']());
        stubConnection({ connectionId: 'c1', bucketPath: 'media/team/', owned: false, type: 'cloud' });
        component['resolveConnectionThenLoad']('c1', component['beginRootListing']());
    }));

    it('marks an owned S3 connection editable whatever its bucket path, and nobody else\'s', () => new Promise<void>(resolve => {
        stubConnection({ connectionId: 'c1', owned: true, type: 'cloud' });
        const seen: [
            boolean,
            boolean
        ][] = [];
        component.bucketSelect.subscribe(sd => {
            seen.push([!!sd.editableConnection, !!sd.editableScope]);
            if (seen.length === 2) {
                expect(seen).toEqual([[true, false], [false, false]]);
                resolve();
            }
        });
        component['resolveConnectionThenLoad']('c1', component['beginRootListing']());
        stubConnection({ connectionId: 'c1', owned: false, type: 'cloud' });
        component['resolveConnectionThenLoad']('c1', component['beginRootListing']());
    }));

    // A corrected bucket path must open the corrected bucket, not reload the misspelled one.
    it('opens the bucket path a saved edit set, read again from the saved connection', async () => {
        const saved = { connectionId: 'c1', connectionName: 'C1', accessKey: 'a', secretKey: 's', serviceEndpoint: '', type: 'cloud' };
        const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
        dynamicService.listConnections = () => of({ connections: [], accountFailed: false });
        component.ngOnInit();
        component.connections = [saved as any];
        component.connection = 'c1';

        const roots: string[] = [];
        component.bucketSelect.subscribe(sd => roots.push(sd.rootId));
        stubConnection({ ...saved, bucketPath: 'media/' });
        (TestBed.inject(ConnectionEditor) as any).saves.next('c1');
        await new Promise(resolve => setTimeout(resolve));

        expect(roots).toEqual(['media']);
    });

    describe('speaking the connector vocabulary', () => {
        const github = { connectionId: 'g1', connectionName: 'My repos', connector: 'github' } as Connection;
        const settle = () => new Promise(resolve => setTimeout(resolve));

        async function openGitHub(): Promise<void> {
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.listConnections = () => of({ connections: [github], accountFailed: false });
            component.connectionId = 'g1';
            component.ngOnInit();
            await settle();
        }

        it('asks for a repository rather than a bucket', async () => {
            await openGitHub();

            expect(component.rootNoun).toBe('Repository');
            expect(component.rootPlaceholder).toBe('Select repository');
        });

        it('names the connector\'s own kind of root', async () => {
            connector.listRoots.mockReturnValue(of(['owner/repo']));

            await openGitHub();

            expect(component.chipTooltip).toBe('Switch connection or repository');
        });

        // The grant this gate asks for is derived from an S3 endpoint, which a connector
        // signed in to has none of — asking anyway shows a permission prompt it cannot answer.
        it('asks for no host grant', async () => {
            await openGitHub();

            expect(hostAccessSpy.isGranted).not.toHaveBeenCalled();
            expect(hostAccessSpy.ensureFor).not.toHaveBeenCalled();
            expect(component.needsAccessConnectionId).toBeNull();
        });

        // Without this the dropdown just renders empty, which reads as "no repositories"
        // rather than "the listing failed". The body below says so, with Try again, and
        // no toast stacks on top of it (T9).
        it('reports a failed listing to the body below, with a retry', async () => {
            connector.listRoots.mockReturnValue(throwError(() => new Error('bad credentials')));

            await openGitHub();

            const failure = TestBed.inject(NewBucketOffers).failure(component.connection);
            expect(failure?.problem.title).toBe('Could not load repositories');
            expect(messageService.add).not.toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));

            connector.listRoots.mockReturnValue(of(['code']));
            connector.listRoots.mockClear();
            failure!.retry();
            expect(connector.listRoots).toHaveBeenCalledTimes(1);
            expect(TestBed.inject(NewBucketOffers).failure(component.connection)).toBeUndefined();
        });

        // "Could not load repositories" reads as a hiccup worth retrying. A rejected
        // token is neither: nothing improves until the connection is signed in again.
        describe('when the connection is not signed in', () => {

            beforeEach(() => {
                environment.target = 'extension';
                flags['GITHUB'] = true;
                connector.listRoots.mockReturnValue(throwError(() => new GitHubNotSignedIn()));
            });

            it('says so rather than reporting a failed listing', async () => {
                await openGitHub();

                expect(component.needsSignInConnectionId).toBe('g1');
                expect(messageService.add).not.toHaveBeenCalled();
            });

            it('offers the way back on the screen where the failure showed up', async () => {
                const fixture = TestBed.createComponent(BucketSelectorComponent);
                const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
                dynamicService.listConnections = () => of({ connections: [github], accountFailed: false });
                fixture.componentInstance.connectionId = 'g1';
                fixture.detectChanges();
                await settle();
                fixture.detectChanges();

                expect(fixture.nativeElement.querySelector('[data-testid="bucket-github-signin"]'))
                    .not.toBeNull();
            });

            it('signs that connection in, then lists what it can now reach', async () => {
                await openGitHub();
                expect(component.needsSignInConnectionId).toBe('g1');

                component.signInAgain('g1');
                connector.listRoots.mockReturnValue(of(['owner/repo']));
                githubCloses[githubCloses.length - 1].next('g1');

                expect(githubDialog.open).toHaveBeenCalledWith({ connectionId: 'g1', connectionName: 'My repos' });
                expect(component.needsSignInConnectionId).toBeNull();
                expect(component.buckets).toEqual([{ name: 'owner/repo' }]);
            });

            it('falls back to the plain report while the flag is off', async () => {
                flags['GITHUB'] = false;

                await openGitHub();

                expect(component.needsSignInConnectionId).toBeNull();
                expect(TestBed.inject(NewBucketOffers).failure(component.connection)).toBeDefined();
            });

        });
    });

    describe('seeding from its inputs', () => {
        const conn = (connectionId: string): S3Connection => ({
            connectionId, connectionName: connectionId, accessKey: 'a', secretKey: 's',
            serviceEndpoint: 'https://s3.wasabisys.com',
        });

        const settle = () => new Promise(resolve => setTimeout(resolve));

        it('says why the list is short when the account could not be read', async () => {
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.listConnections = () => of({ connections: [], accountFailed: true });
            const fixture = TestBed.createComponent(BucketSelectorComponent);

            fixture.detectChanges();
            await settle();
            fixture.detectChanges();

            expect(fixture.nativeElement.querySelector('[data-testid="bucket-account-unreachable"]')).not.toBeNull();
        });

        it('lets the newest listing win when an older one answers late', async () => {
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            const first = new Subject<any>();
            const second = new Subject<any>();
            let call = 0;
            dynamicService.listConnections = () => (++call === 1 ? first : second);
            const fixture = TestBed.createComponent(BucketSelectorComponent);
            const picker = fixture.componentInstance;

            fixture.detectChanges();
            await settle();
            picker.retryListing();
            await settle();

            second.next({ connections: [conn('c-recovered')], accountFailed: false });
            second.complete();
            await settle();
            first.next({ connections: [], accountFailed: true });
            first.complete();
            await settle();

            expect(picker.accountUnreachable).toBe(false);
            expect(picker.connections.map(c => c.connectionId)).toEqual(['c-recovered']);
        });

        it('clears the notice when Try again succeeds, through the button itself', async () => {
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            let call = 0;
            dynamicService.listConnections = () => of(++call === 1
                ? { connections: [], accountFailed: true }
                : { connections: [conn('c-recovered')], accountFailed: false });
            const fixture = TestBed.createComponent(BucketSelectorComponent);

            fixture.detectChanges();
            await settle();
            fixture.detectChanges();

            const retry = fixture.nativeElement.querySelector('[data-testid="bucket-retry-listing"]');
            expect(retry).not.toBeNull();

            retry.click();
            await settle();
            fixture.detectChanges();

            expect(fixture.nativeElement.querySelector('[data-testid="bucket-account-unreachable"]')).toBeNull();
        });

        // The picker is the only place a shared connection can be opened from.
        it('asks for shared connections too', async () => {
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            const asked: boolean[] = [];
            dynamicService.listConnections = (includeShared: boolean) => {
                asked.push(includeShared);
                return of({ connections: [], accountFailed: false });
            };

            TestBed.createComponent(BucketSelectorComponent).detectChanges();
            await settle();

            expect(asked).toEqual([true]);
        });

        it('says so when the listing itself fails, not only the account half', async () => {
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.listConnections = () => throwError(() => new Error('backend down'));
            const fixture = TestBed.createComponent(BucketSelectorComponent);

            fixture.detectChanges();
            await settle();
            fixture.detectChanges();

            expect(fixture.nativeElement.querySelector('[data-testid="bucket-account-unreachable"]').textContent)
                .toContain('Your connections could not be loaded just now.');
        });

        // listRoots takes seconds. A pick that supersedes an earlier one must not have
        // the earlier answer land on top of it.
        // The dropdown otherwise kept the previous connection's buckets on screen until
        // the new listing answered, and offered them for picking.
        describe('while another connection\'s buckets are on their way', () => {
            let listing: Subject<string[]>;

            beforeEach(async () => {
                const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
                dynamicService.getConnection = () => of({ connectionId: 'c1', bucketPath: '' });
                component.connections = [conn('c-first'), conn('c-second')];
                connector.listRoots.mockReturnValue(of(['from-first']));
                await component.onConnectionSelect({ value: 'c-first' } as any);
                await settle();
                expect(component.buckets.map(b => b.name), 'precondition').toEqual(['from-first']);

                listing = new Subject<string[]>();
                connector.listRoots.mockReturnValue(listing);
                await component.onConnectionSelect({ value: 'c-second' } as any);
            });

            it('clears the previous buckets the moment the connection changes, and says it is loading', () => {
                expect(component.buckets).toEqual([]);
                expect(component.bucketsLoading).toBe(true);
                expect(component.bucketPlaceholder).toBe('Loading buckets…');
            });

            it('stops saying so once the listing answers', async () => {
                listing.next(['from-second']);
                listing.complete();
                await settle();

                expect(component.bucketsLoading).toBe(false);
                expect(component.bucketPlaceholder).toBe('Select bucket');
                expect(component.buckets.map(b => b.name)).toEqual(['from-second']);
            });

            it('stops saying so when the listing fails', async () => {
                listing.error(new Error('no'));
                await settle();

                expect(component.bucketsLoading).toBe(false);
                expect(component.buckets).toEqual([]);
            });
        });

        it('stops saying the buckets are loading when the host grant is refused', async () => {
            component.connections = [conn('c-first')];
            hostAccessSpy.ensureFor.mockResolvedValue(false);

            await component.onConnectionSelect({ value: 'c-first' } as any);

            expect(component.bucketsLoading).toBe(false);
            expect(component.needsAccessConnectionId).toBe('c-first');
        });

        // The flag is raised before the check and lowered on every way out of it, or a
        // check that throws leaves a spinner nothing can clear and a dropdown that will
        // not open until another connection is picked.
        it('stops saying the buckets are loading when the grant check throws', async () => {
            component.connections = [conn('c-first')];
            hostAccessSpy.ensureFor.mockRejectedValue(new Error('origin pattern refused'));

            await expect(component.onConnectionSelect({ value: 'c-first' } as any)).rejects.toThrow();

            expect(component.bucketsLoading).toBe(false);
        });

        // The auto-load at mount goes through the same funnel as a pick: between the
        // connections landing and the roots landing the dropdown otherwise read "Select
        // bucket" over an empty list, and opened to it.
        it('says the buckets are loading from the moment the connections are, at mount', async () => {
            const connections = new Subject<unknown>();
            const record = new Subject<unknown>();
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.listConnections = () => connections;
            dynamicService.getConnection = () => record;
            component.connectionId = 'c-first';

            component.ngOnInit();
            expect(component.bucketsLoading, 'while the connections are listed').toBe(true);

            connections.next({ connections: [conn('c-first')], accountFailed: false });
            connections.complete();
            await settle();
            expect(component.bucketsLoading, 'while the record is read').toBe(true);
            expect(component.bucketPlaceholder).toBe('Loading buckets…');

            record.next({ connectionId: 'c-first', bucketPath: '' });
            record.complete();
            await settle();
            expect(component.bucketsLoading).toBe(false);
        });

        // The generation is begun at the pick, not at the listing: a pick that never reaches
        // a listing — refused at the grant, found scoped, its record unreadable — must still
        // retire the listing before it, or that one lands under the new connection: its
        // roots in the dropdown, its root picked, its storage emitted with the new
        // connection's access.
        describe('an earlier connection\'s listing still in flight', () => {
            let first: Subject<string[]>;
            let emitted: ConnectionScope[];
            let saveBucket: Mock;

            beforeEach(async () => {
                first = new Subject<string[]>();
                connector.listRoots.mockReturnValue(first);
                const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
                dynamicService.getConnection = () => of({ connectionId: 'c-first', bucketPath: '' });
                component.connections = [conn('c-first'), conn('c-second')];
                await component.onConnectionSelect({ value: 'c-first' } as any);
                emitted = [];
                component.bucketSelect.subscribe(scope => emitted.push(scope));
                saveBucket = vi.spyOn(TestBed.inject(S3StateService), 'saveBucket').mockImplementation(() => undefined);
            });

            const landsNowhere = () => {
                first.next(['from-first']);
                first.complete();

                expect(component.buckets).toEqual([]);
                expect(saveBucket).not.toHaveBeenCalled();
                expect(emitted.map(scope => scope.rootId)).not.toContain('from-first');
            };

            it('does not land after a pick refused at the host grant', async () => {
                hostAccessSpy.ensureFor.mockResolvedValue(false);
                await component.onConnectionSelect({ value: 'c-second' } as any);

                landsNowhere();
                expect(component.bucketsLoading).toBe(false);
                expect(component.needsAccessConnectionId).toBe('c-second');
            });

            it('does not land after a pick that turns out scoped', async () => {
                stubConnection({ connectionId: 'c-second', bucketPath: 'team-bucket/reports/' });
                await component.onConnectionSelect({ value: 'c-second' } as any);

                landsNowhere();
                expect(component.scoped).toBe(true);
                expect(component.bucket).toBe('team-bucket');
            });

            it('does not land after a pick whose record could not be read', async () => {
                const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
                dynamicService.getConnection = () => throwError(() => new Error('gone'));
                await component.onConnectionSelect({ value: 'c-second' } as any);

                landsNowhere();
                expect(component.bucketsLoading).toBe(false);
                expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Could not read this connection.' }));
            });
        });

        // On web the record is a round trip too, so it can answer after a later pick.
        it('ignores the record of a superseded pick', async () => {
            const firstRecord = new Subject<unknown>();
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.getConnection = (id: string) => id === 'c-first' ? firstRecord : of({ connectionId: 'c-second', bucketPath: '' });
            connector.listRoots.mockReturnValue(of(['from-second']));
            component.connections = [conn('c-first'), conn('c-second')];

            await component.onConnectionSelect({ value: 'c-first' } as any);
            await component.onConnectionSelect({ value: 'c-second' } as any);
            firstRecord.next({ connectionId: 'c-first', bucketPath: 'first-bucket/' });
            firstRecord.complete();

            expect(component.scoped).toBe(false);
            expect(component.buckets.map(b => b.name)).toEqual(['from-second']);
            expect(component.bucketsLoading).toBe(false);
        });

        it('does not let a superseded bucket listing win', async () => {
            const first = new Subject<string[]>();
            const second = new Subject<string[]>();
            let call = 0;
            connector.listRoots.mockImplementation(() => (++call === 1 ? first : second));
            const stateService = TestBed.inject(S3StateService) as any;
            const saveBucket = vi.spyOn(stateService, 'saveBucket').mockImplementation(() => undefined);
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.getConnection = () => of({ connectionId: 'c1', bucketPath: '' });
            component.connections = [conn('c-first'), conn('c-second')];

            await component.onConnectionSelect({ value: 'c-first' } as any);
            await component.onConnectionSelect({ value: 'c-second' } as any);

            second.next(['from-second']);
            second.complete();
            first.next(['from-first']);
            first.complete();
            await settle();

            expect(component.buckets.map(b => b.name)).toEqual(['from-second']);
            expect(vi.mocked(saveBucket).mock.calls.map(a => a[0])).toEqual(['c-second']);
        });

        it('opens the connection its input names, not the remembered one', async () => {
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.listConnections = () => of({ connections: [conn('c-remembered'), conn('c-input')], accountFailed: false });
            const stateService = TestBed.inject(S3StateService) as any;
            stateService.getCurrentConnection = () => 'c-remembered';
            component.connectionId = 'c-input';

            component.ngOnInit();
            await settle();

            expect(component.connection).toBe('c-input');
        });

        // Reopening where the user left off. Only a pane that was never given a
        // connection reaches this; a cloned pane always carries one.
        it('falls back to the remembered connection when it has no input', async () => {
            const dynamicService = TestBed.inject(DynamicS3ConnectionService) as any;
            dynamicService.listConnections = () => of({ connections: [conn('c-remembered')], accountFailed: false });
            const stateService = TestBed.inject(S3StateService) as any;
            stateService.getCurrentConnection = () => 'c-remembered';

            component.ngOnInit();
            await settle();

            expect(component.connection).toBe('c-remembered');
        });

        it('opens the bucket its input names, not the remembered one', () => {
            connector.listRoots.mockReturnValue(of(['b1', 'b2']));
            const stateService = TestBed.inject(S3StateService) as any;
            stateService.getCurrentBucket = () => 'b1';
            component.connection = 'conn-1';
            component.bucket = 'b2';

            loadBucketsOf('conn-1');

            expect(component.bucket).toBe('b2');
        });

        it('falls back to the remembered bucket when it has no input', () => {
            connector.listRoots.mockReturnValue(of(['b1', 'b2']));
            const stateService = TestBed.inject(S3StateService) as any;
            stateService.getCurrentBucket = () => 'b2';
            component.connection = 'conn-1';

            loadBucketsOf('conn-1');

            expect(component.bucket).toBe('b2');
        });

        it('falls back to the first bucket when the remembered one is gone', () => {
            connector.listRoots.mockReturnValue(of(['b1', 'b2']));
            const stateService = TestBed.inject(S3StateService) as any;
            stateService.getCurrentBucket = () => 'deleted-bucket';
            component.connection = 'conn-1';

            expect(() => loadBucketsOf('conn-1')).not.toThrow();
            expect(component.bucket).toBe('b1');
        });

        // Carried debt: the remembered bucket is keyed by connection, so two panes on
        // one connection share it. A per-pane record would replace this.
        it('remembers the bucket against the connection, not the pane', () => {
            connector.listRoots.mockReturnValue(of(['b1']));
            const stateService = TestBed.inject(S3StateService) as any;
            const saveBucket = vi.spyOn(stateService, 'saveBucket').mockImplementation(() => undefined);
            component.connection = 'conn-1';

            loadBucketsOf('conn-1');

            expect(saveBucket).toHaveBeenCalledWith('conn-1', 'b1');
        });

        it('fires first_bucket_listed once across two instances', async () => {
            environment.target = 'extension';
            const second = TestBed.createComponent(BucketSelectorComponent).componentInstance;

            (component as any).notifyFirstBucketListed([{ name: 'b1' }]);
            (second as any).notifyFirstBucketListed([{ name: 'b1' }]);
            await settle();

            expect(analyticsService.trackFirstBucketListed).toHaveBeenCalledTimes(1);
        });
    });

    describe('compact mode', () => {

        function renderCompact(overrides: Partial<BucketSelectorComponent> = {}) {
            const service = TestBed.inject(DynamicS3ConnectionService) as any;
            service.listConnections = () => of({ connections: overrides.connections ?? [], accountFailed: false });
            const fixture = TestBed.createComponent(BucketSelectorComponent);
            Object.assign(fixture.componentInstance, { compact: true }, overrides);
            fixture.detectChanges();
            return fixture;
        }

        it('draws a chip naming the connection, and the dropdowns only when not compact', () => {
            const compact = renderCompact({
                connections: [{ connectionId: 'c1', connectionName: 'Acme Production' } as S3Connection],
                connection: 'c1',
            });
            const compactHost = compact.nativeElement as HTMLElement;
            const chip = compactHost.querySelector('[data-testid="storage-chip"]');

            expect(chip, 'compact draws a chip').not.toBeNull();
            expect(chip!.textContent, 'the chip names the connection').toContain('Acme Production');
            expect(chip!.querySelector('[data-testid="storage-chip-scoped"]'), 'an unscoped connection gets no badge').toBeNull();
            expect(compactHost.querySelector('p-select'), 'compact draws no dropdowns').toBeNull();

            const full = TestBed.createComponent(BucketSelectorComponent);
            full.detectChanges();
            const fullHost = full.nativeElement as HTMLElement;

            expect(fullHost.querySelector('[data-testid="storage-chip"]'), 'full draws no chip').toBeNull();
            expect(fullHost.querySelector('p-select'), 'full draws the dropdowns').not.toBeNull();
        });

        // The badge is the whole scope signal; reprinting bucket + prefix here would put
        // the path on screen a third time, beside the breadcrumb that already has it.
        it('badges a scoped connection without reprinting its path', () => {
            const fixture = renderCompact({
                connections: [{ connectionId: 'c1', connectionName: 'Team Folder' } as S3Connection],
                connection: 'c1',
                bucket: 'acme-media-archive',
                scoped: true,
                scopedLabel: 'acme-media-archive/team',
                scopedPrefix: 'team/',
            });
            const chip = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="storage-chip"]')!;

            expect(chip.querySelector('[data-testid="storage-chip-scoped"]')).not.toBeNull();
            expect(chip.textContent).not.toContain('acme-media-archive');

            fixture.componentInstance.pickerVisible = true;
            fixture.detectChanges();
            expect((fixture.nativeElement as HTMLElement).querySelectorAll('.picker-label').length, 'a scoped connection has no bucket field, so no stray Bucket label').toBe(1);
        });

        it('labels the fields in the dialog and nowhere else', () => {
            const compact = renderCompact();
            compact.componentInstance.pickerVisible = true;
            compact.detectChanges();
            const compactLabels = (compact.nativeElement as HTMLElement).querySelectorAll('.picker-label');
            expect(compactLabels.length, 'compact labels both fields').toBe(2);

            const full = TestBed.createComponent(BucketSelectorComponent);
            full.detectChanges();
            expect((full.nativeElement as HTMLElement).querySelectorAll('.picker-label').length, 'the toolbar row stays unlabelled').toBe(0);
        });

        it('says only what the chip does, not where it is: the breadcrumb shows that', () => {
            const fixture = renderCompact({
                connections: [{ connectionId: 'c1', connectionName: 'Acme' } as S3Connection],
                connection: 'c1',
                bucket: 'acme-media-archive',
            });

            expect(fixture.componentInstance.chipTooltip).toBe('Switch connection or bucket');

            fixture.componentInstance.scoped = true;
            fixture.componentInstance.scopedLabel = 'acme-media-archive/team';
            expect(fixture.componentInstance.chipTooltip, 'a scoped connection has no bucket to switch').toBe('Switch connection');
        });

        // A future edit moving this inside the picker template would hide the only route
        // out of a missing host grant behind the dialog, with the suite green.
        it('still offers Grant access below the chip', () => {
            const fixture = renderCompact({ needsAccessConnectionId: 'c1' });

            expect((fixture.nativeElement as HTMLElement)
                .querySelector('[data-testid="bucket-needs-access"]')).not.toBeNull();

            fixture.componentInstance.pickerVisible = true;
            fixture.detectChanges();
            expect((fixture.nativeElement as HTMLElement)
                .querySelector('p-dialog [data-testid="bucket-needs-access"]'), 'the grant-access row must not be trapped inside the dialog').toBeNull();
        });

        it('closes when a bucket is picked', () => {
            const fixture = renderCompact({ connection: 'c1' });
            fixture.componentInstance.pickerVisible = true;

            fixture.componentInstance.onBucketSelect({ value: 'acme-media-archive' } as any);

            expect(fixture.componentInstance.pickerVisible).toBe(false);
        });

        // loadBuckets auto-emits buckets[0] right after a connection is chosen. Closing
        // on that emission would make the bucket list unreachable.
        it('stays open while the buckets of a newly picked connection load', async () => {
            connector.listRoots.mockReturnValue(of(['acme-media-archive', 'acme-staging-uploads']));
            const fixture = renderCompact({
                connections: [{ connectionId: 'c1', connectionName: 'Acme', bucketPath: '' } as S3Connection],
                connection: 'c1',
            });
            fixture.componentInstance.pickerVisible = true;

            await fixture.componentInstance.onConnectionSelect({ value: 'c1' } as any);

            expect(fixture.componentInstance.pickerVisible).toBe(true);
            expect(fixture.componentInstance.bucket).toBe('acme-media-archive');
        });

        // A scoped connection renders no bucket dropdown, so its pick has no second step.
        it('closes when a picked connection turns out to be scoped', async () => {
            stubConnection({ connectionId: 'c1', bucketPath: 'b/team/' });
            const fixture = renderCompact({
                connections: [{ connectionId: 'c1', connectionName: 'Team', bucketPath: 'b/team/' } as S3Connection],
                connection: 'c1',
            });
            fixture.componentInstance.pickerVisible = true;

            await fixture.componentInstance.onConnectionSelect({ value: 'c1' } as any);

            expect(fixture.componentInstance.scoped).toBe(true);
            expect(fixture.componentInstance.pickerVisible).toBe(false);
        });
    });
});

// Against the real PrimeNG dropdown: the suite above runs under NO_ERRORS_SCHEMA,
// where <p-select> renders as an empty element and proves nothing about the templates.
describe('BucketSelectorComponent, marking where a connection is held', () => {

    const CONNECTIONS: Connection[] = [
        { connectionId: 'c1', connectionName: 'On this laptop', type: ConnectionTypeEnum.local } as S3Connection,
        { connectionId: 'c2', connectionName: 'In the account', type: ConnectionTypeEnum.cloud, owned: true } as S3Connection,
        { connectionId: 'c3', connectionName: 'From a colleague', type: ConnectionTypeEnum.cloud, owned: false } as S3Connection,
    ];

    // ngModel writes the dropdown's value in a microtask, so the closed label is still
    // the placeholder after one detectChanges().
    async function render(selected?: string, list: Connection[] = CONNECTIONS, roots: Observable<string[]> = of([])) {
        const connector = fakeConnector();
        connector.listRoots.mockReturnValue(roots);
        const registry = spyObj<ConnectorRegistry>('ConnectorRegistry', ['for']);
        registry.for.mockReturnValue(connector);
        TestBed.configureTestingModule({
            declarations: [BucketSelectorComponent],
            imports: [SelectModule, TagModule, FormsModule, NoopAnimationsModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: DynamicS3ConnectionService, useValue: {
                        listConnections: () => of({ connections: list, accountFailed: false }),
                        getConnection: () => of({ bucketPath: '' })
                    } },
                S3StateService,
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', [
                    'trackExplorerConnectionSelected', 'trackExplorerBucketSelected', 'trackFirstBucketListed'
                ]) },
                { provide: OnboardingStateService, useValue: { isFirstBucketListed: () => Promise.resolve(true),
                        markFirstBucketListed: () => Promise.resolve() } },
                { provide: HostAccessService, useValue: { ensureFor: () => Promise.resolve(true),
                        isGranted: () => Promise.resolve(true) } },
                { provide: ConnectorRegistry, useValue: registry },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: GitHubConnectDialogService, useValue: spyObj<GitHubConnectDialogService>('GitHubConnectDialogService', ['open']) },
                { provide: CreateBucketDialogService, useValue: spyObj<CreateBucketDialogService>('CreateBucketDialogService', ['open']) },
            ],
        });
        const fixture = TestBed.createComponent(BucketSelectorComponent);
        fixture.componentInstance.connections = list;
        if (selected) {
            fixture.componentInstance.connection = selected;
        }
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        return fixture;
    }

    /** The connection dropdown's option list, opened. */
    function openOptions(fixture: ComponentFixture<BucketSelectorComponent>): HTMLElement[] {
        const dropdown = fixture.debugElement.queryAll(By.directive(Select))[0]
            .componentInstance as Select;
        dropdown.show();
        fixture.detectChanges();
        return Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.p-select-option')) as HTMLElement[];
    }

    it('marks each option with where its connection is held', async () => {
        const options = openOptions(await render());

        expect(options.length, 'the three connections render as options').toBe(3);
        expect(options[0].textContent, 'a device connection is left unmarked').not.toContain('Cloud');
        expect(options[1].textContent).toContain('Cloud');
        expect(options[2].textContent).toContain('Shared');
    });

    // Picking one closes the panel, so the marking has to survive into the closed label
    // or it disappears the moment it matters.
    it('keeps the marking on the connection already picked', async () => {
        const label = ((await render('c2')).nativeElement as HTMLElement)
            .querySelector('.p-select-label') as HTMLElement;

        expect(label.textContent).toContain('In the account');
        expect(label.textContent).toContain('Cloud');
    });

    it('leaves a device connection unmarked in the label too', async () => {
        const label = ((await render('c1')).nativeElement as HTMLElement)
            .querySelector('.p-select-label') as HTMLElement;

        expect(label.textContent).toContain('On this laptop');
        expect(label.textContent.trim()).toBe('On this laptop');
    });

    it('marks nothing when every connection is held the same way', async () => {
        const fixture = await render(undefined, CONNECTIONS.filter(c => c.type === ConnectionTypeEnum.cloud && c.owned !== false));
        const options = openOptions(fixture);

        expect(options.length).toBe(1);
        expect(options[0].textContent).not.toContain('Cloud');
    });

    // The e2e pick helpers wait for this handle to go before clicking. Pinned here so a
    // renamed handle fails a unit test rather than making the wait pass vacuously.
    it('shows the spinner the e2e pick helpers wait on while the roots are on their way', async () => {
        const fixture = await render(undefined, CONNECTIONS, new Subject<string[]>());
        await fixture.componentInstance.onConnectionSelect({ value: 'c1' } as any);
        fixture.detectChanges();

        const spinners = Array.from((fixture.nativeElement as HTMLElement)
            .querySelectorAll('[data-testid="selector-loading"]'));
        expect(spinners.length, 'on the bucket dropdown, and only there').toBe(1);
        expect(spinners[0].closest('.p-select-dropdown')).not.toBeNull();
    });
});
