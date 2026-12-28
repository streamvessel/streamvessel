import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { of, Subject, throwError } from 'rxjs';
import { MessageService } from 'primeng/api';
import { BucketSelectorComponent } from './bucket-selector.component';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { S3StateService } from '../../service/s3-state.service';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { AnalyticsService } from '../../../../service/analytics.service';
import { OnboardingStateService } from '../../../../service/onboarding-state.service';
import { ActivationEvents } from '../../../../extension-points/activation-events';
import { HostAccessService } from '../../service/host-access.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { fakeConnector, FAKE_CAPABILITIES } from '../../connectors/testing/fake-connector';
import { GitHubConnectDialogService } from '../github-connect/github-connect-dialog.service';
import { FeaturesService } from '../../../../service/features.service';
import { CreateBucketDialogService } from '../create-bucket/create-bucket-dialog.service';
import { BucketListChanges } from '../../service/bucket-list-changes';
import { NewBucketOffers } from '../../service/new-bucket-offers';
import { CreatedBucket } from '../../service/dto/CreatedBucket';
import { ConnectionScope } from '../../common/connection-scope';
import { S3Connection } from '../../service/dto/S3Connection';
import { Connection } from '../../service/dto/connection';
import { environment } from '../../../../../environments/environment';
import { spyObj } from '../../../../../testing/spy-obj';

const OWN: S3Connection = {
    connectionId: 'c1', connectionName: 'Mine', connector: 's3',
    accessKey: 'a', secretKey: 's', serviceEndpoint: '', region: 'eu-west-1',
} as S3Connection;
const SHARED: S3Connection = { ...OWN, connectionId: 'c2', connectionName: 'Theirs', owned: false };
const MINIO: S3Connection = { ...OWN, connectionId: 'c3', connectionName: 'MinIO', serviceEndpoint: 'https://minio.example.test' };

describe('BucketSelectorComponent, creating a bucket', () => {
    let connector: MockedObject<Connector>;
    let dialog: MockedObject<CreateBucketDialogService>;
    let closes: Subject<CreatedBucket | undefined>;
    let messages: MockedObject<MessageService>;
    let record: S3Connection;

    function create(connections: Connection[] = [OWN]): BucketSelectorComponent {
        TestBed.configureTestingModule({
            declarations: [BucketSelectorComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ActivationEvents, useValue: spyObj<ActivationEvents>('ActivationEvents', ['emit']) },
                { provide: DynamicS3ConnectionService, useValue: {
                        listConnections: () => of({ connections, accountFailed: false }),
                        getConnection: () => of(record)
                    } },
                S3StateService,
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', [
                    'trackExplorerConnectionSelected', 'trackExplorerBucketSelected', 'trackFirstBucketListed', 'trackCorsFixApplied',
                    'trackCorsFixResult'
                ]) },
                // Not yet listed: only a packaged target asks, and only the first-bucket spec sets one.
                { provide: OnboardingStateService, useValue: { isFirstBucketListed: () => Promise.resolve(false),
                        markFirstBucketListed: () => Promise.resolve() } },
                { provide: HostAccessService, useValue: { ensureFor: () => Promise.resolve(true),
                        isGranted: () => Promise.resolve(true) } },
                { provide: ConnectorRegistry, useValue: { for: () => connector } },
                { provide: MessageService, useValue: messages },
                { provide: GitHubConnectDialogService, useValue: spyObj<GitHubConnectDialogService>('GitHubConnectDialogService', ['open']) },
                { provide: CreateBucketDialogService, useValue: dialog },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
            ],
        });
        const component = TestBed.createComponent(BucketSelectorComponent).componentInstance;
        component.ngOnInit();
        return component;
    }

    /** Picks `connection` the way a user does and waits for its listing to land. */
    async function pick(component: BucketSelectorComponent, connection: S3Connection): Promise<void> {
        record = connection;
        component.connections = [OWN, SHARED, MINIO];
        component.connection = connection.connectionId;
        await component.onConnectionSelect({ value: connection.connectionId } as any);
    }

    beforeEach(() => {
        record = OWN;
        connector = fakeConnector();
        connector.capabilities.mockReturnValue(FAKE_CAPABILITIES);
        connector.listRoots.mockReturnValue(of(['alpha', 'gamma']));
        closes = new Subject();
        dialog = spyObj<CreateBucketDialogService>('CreateBucketDialogService', ['open']);
        dialog.open.mockReturnValue({ onClose: closes } as any);
        messages = spyObj<MessageService>('MessageService', ['add', 'clear']);
    });

    it('offers it on an owned, unscoped connection once its buckets are listed', async () => {
        const component = create();
        await pick(component, OWN);

        expect(component.canCreateBucket).toBe(true);
        expect(component.noBucketsYet).toBe(false);
    });

    it('withholds it from a connection shared with the user', async () => {
        const component = create();
        await pick(component, SHARED);

        expect(component.canCreateBucket).toBe(false);
    });

    it('withholds it from a scoped connection', async () => {
        const component = create();
        await pick(component, { ...OWN, bucketPath: 'alpha/team/' });

        expect(component.scoped).toBe(true);
        expect(component.canCreateBucket).toBe(false);
    });

    it('withholds it from a GovCloud connection, whose keys reach no commercial region', async () => {
        const gov = { ...OWN, serviceEndpoint: 'https://s3.us-gov-west-1.amazonaws.com' };
        const component = create([gov]);
        component.connections = [gov];
        record = gov;
        component.connection = 'c1';
        await component.onConnectionSelect({ value: 'c1' } as any);

        expect(component.canCreateBucket).toBe(false);
        component.openCreateBucket();
        expect(dialog.open, 'nor opens a dialog it could not fill').not.toHaveBeenCalled();
    });

    it('withholds it where the host grant was refused', async () => {
        const component = create();
        record = OWN;
        component.connections = [OWN];
        component.connection = 'c1';
        // Both: the mount's own listing checks without prompting, and may land after the pick.
        const hostAccess = TestBed.inject(HostAccessService) as any;
        hostAccess.ensureFor = () => Promise.resolve(false);
        hostAccess.isGranted = () => Promise.resolve(false);
        await component.onConnectionSelect({ value: 'c1' } as any);

        expect(component.needsAccessConnectionId).toBe('c1');
        expect(component.canCreateBucket).toBe(false);
    });

    it('withholds it from a connector that adds no roots', async () => {
        connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, addRoot: false });
        const component = create();
        await pick(component, OWN);

        expect(component.canCreateBucket).toBe(false);
    });

    it('withholds it while the buckets are on their way', async () => {
        const pending = new Subject<string[]>();
        connector.listRoots.mockReturnValue(pending);
        const component = create();
        await pick(component, OWN);

        expect(component.canCreateBucket).toBe(false);
        pending.next([]);
        expect(component.canCreateBucket).toBe(true);
    });

    it('says a connection with no buckets has none yet, but not one whose listing failed', async () => {
        connector.listRoots.mockReturnValue(of([]));
        const component = create();
        await pick(component, OWN);
        expect(component.noBucketsYet).toBe(true);

        connector.listRoots.mockReturnValue(throwError(() => new Error('offline')));
        await component.grantAccess('c1');
        expect(component.buckets).toEqual([]);
        expect(component.noBucketsYet, 'nothing listed is not "no buckets"').toBe(false);
    });

    it('tells the pane its connection has no bucket, though it opened on one', async () => {
        connector.listRoots.mockReturnValue(of([]));
        const component = create();
        const emitted: ConnectionScope[] = [];
        component.bucketSelect.subscribe(scope => emitted.push(scope));
        component.bucket = 'deleted-elsewhere';
        record = OWN;
        component.connections = [OWN];
        component.connection = 'c1';
        await component.grantAccess('c1');

        expect(component.bucket).toBe('');
        expect(emitted[emitted.length - 1]).toEqual(expect.objectContaining({ connectionId: 'c1', rootId: '' }));
    });

    // The body below says so where the files would be; the selector's row stays one line.
    it('offers the explorer body a first bucket while the connection has none', async () => {
        connector.listRoots.mockReturnValue(of([]));
        const component = create();
        const offers = TestBed.inject(NewBucketOffers);
        await pick(component, OWN);

        const open = offers.opener('c1');
        expect(open).toBeDefined();
        open();
        expect(dialog.open).toHaveBeenCalled();

        closes.next({ name: 'first', cors: null });
        expect(offers.opener('c1'), 'withdrawn once it has one').toBeUndefined();
    });

    it('withdraws the offer when it lists another connection, and when it goes', async () => {
        connector.listRoots.mockReturnValue(of([]));
        const component = create();
        const offers = TestBed.inject(NewBucketOffers);
        await pick(component, OWN);
        expect(offers.opener('c1')).toBeDefined();

        connector.listRoots.mockReturnValue(of(['alpha']));
        await pick(component, MINIO);
        expect(offers.opener('c1')).toBeUndefined();
        expect(offers.opener('c3')).toBeUndefined();

        connector.listRoots.mockReturnValue(of([]));
        await pick(component, MINIO);
        expect(offers.opener('c3')).toBeDefined();
        TestBed.resetTestingModule();
        expect(offers.opener('c3'), 'destroyed').toBeUndefined();
    });

    it('hands the dialog the region offer of the connection picked', async () => {
        const component = create();
        await pick(component, OWN);
        component.openCreateBucket();
        expect(vi.mocked(dialog.open).mock.lastCall[0]).toEqual(expect.objectContaining({
            connectionId: 'c1', connectionName: 'Mine', existing: ['alpha', 'gamma'],
        }));
        expect(vi.mocked(dialog.open).mock.lastCall[0].offer)
            .toEqual(expect.objectContaining({ field: 'choose', region: 'eu-west-1', aws: true }));

        await pick(component, MINIO);
        component.openCreateBucket();
        expect(vi.mocked(dialog.open).mock.lastCall[0].offer)
            .toEqual(expect.objectContaining({ field: 'free', region: '' }));
    });

    it('selects and opens the bucket it created, in order among the others', async () => {
        const component = create();
        const emitted: ConnectionScope[] = [];
        component.bucketSelect.subscribe(scope => emitted.push(scope));
        await pick(component, OWN);
        component.openCreateBucket();

        closes.next({ name: 'beta', region: 'eu-west-1', cors: null });

        expect(component.buckets.map(b => b.name)).toEqual(['alpha', 'beta', 'gamma']);
        expect(component.bucket).toBe('beta');
        expect(emitted[emitted.length - 1]).toEqual(expect.objectContaining({ connectionId: 'c1', rootId: 'beta' }));
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
    });

    it('counts a first bucket made here as the first one listed', async () => {
        const target = environment.target;
        environment.target = 'extension';
        (BucketSelectorComponent as any).firstBucketNotified = false;
        try {
            connector.listRoots.mockReturnValue(of([]));
            const component = create();
            await pick(component, OWN);
            component.openCreateBucket();

            closes.next({ name: 'first', cors: null });
            await new Promise(resolve => setTimeout(resolve));

            expect(TestBed.inject(AnalyticsService).trackFirstBucketListed).toHaveBeenCalled();
        }
        finally {
            environment.target = target;
        }
    });

    it('warns when the backend could not set the new bucket\'s CORS rules', async () => {
        const component = create();
        await pick(component, OWN);
        component.openCreateBucket();

        closes.next({ name: 'beta', cors: { bucket: 'beta', status: 'FAILED', error: 'AccessDenied' } });

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
    });

    // The toast's own button, rather than a trip to Connections.
    it('offers Try CORS again on that toast, which writes the rule for the one bucket', async () => {
        const component = create();
        await pick(component, OWN);
        component.openCreateBucket();
        connector.applyCorsRule!.mockReturnValue(of({ bucket: 'beta', status: 'CONFIGURED' as const, error: null }));

        closes.next({ name: 'beta', cors: { bucket: 'beta', status: 'FAILED', error: 'AccessDenied' } });
        const toast = vi.mocked(messages.add).mock.lastCall[0];
        expect(toast.key).toBe(component.corsToastKey);
        expect(toast.data).toEqual({ connectionId: 'c1', rootId: 'beta', connector: 's3' });

        component.retryCors(toast.data);

        expect(connector.applyCorsRule).toHaveBeenCalledTimes(1);

        expect(connector.applyCorsRule).toHaveBeenCalledWith({ connectionId: 'c1', rootId: 'beta', connector: 's3' });
        expect(messages.clear).toHaveBeenCalledWith(component.corsToastKey);
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'success', summary: 'CORS rule added to beta'
        }));
    });

    it('shows the provider\'s reason when the rule is refused again', async () => {
        const component = create();
        await pick(component, OWN);
        connector.applyCorsRule!.mockReturnValue(of({ bucket: 'beta', status: 'FAILED' as const, error: 'AccessDenied' }));

        component.retryCors({ connectionId: 'c1', rootId: 'beta', connector: 's3' });

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'error', detail: 'AccessDenied'
        }));
    });

    it('changes nothing when the dialog is dismissed', async () => {
        const component = create();
        await pick(component, OWN);
        const before = component.bucket;
        component.openCreateBucket();

        closes.next(undefined);

        expect(component.bucket).toBe(before);
        expect(messages.add).not.toHaveBeenCalled();
    });

    it('adds a peer selector\'s new bucket without a listing, and without moving', async () => {
        const component = create();
        const emitted: ConnectionScope[] = [];
        await pick(component, OWN);
        component.bucketSelect.subscribe(scope => emitted.push(scope));
        connector.listRoots.mockClear();

        TestBed.inject(BucketListChanges).notify('c1', 'beta');

        expect(component.buckets.map(b => b.name)).toEqual(['alpha', 'beta', 'gamma']);
        expect(component.bucket).toBe('alpha');
        expect(connector.listRoots).not.toHaveBeenCalled();
        expect(emitted, 'the pane below is not reloaded').toEqual([]);
    });

    // The listing out may have been asked before the create, and answer without it.
    it('keeps a peer\'s new bucket that arrives while its own listing is out', async () => {
        const pending = new Subject<string[]>();
        connector.listRoots.mockReturnValue(pending);
        const component = create();
        await pick(component, OWN);

        TestBed.inject(BucketListChanges).notify('c1', 'beta');
        pending.next(['alpha', 'gamma']);

        expect(component.buckets.map(b => b.name)).toEqual(['alpha', 'beta', 'gamma']);
    });

    it('takes no news of its own create, nor of another connection\'s', async () => {
        const component = create();
        await pick(component, OWN);
        component.openCreateBucket();
        closes.next({ name: 'beta', cors: null });

        TestBed.inject(BucketListChanges).notify('elsewhere', 'zeta');

        expect(component.buckets.map(b => b.name)).toEqual(['alpha', 'beta', 'gamma']);
    });
});
