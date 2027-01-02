import type { MockedObject } from 'vitest';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import { NgxFilesizeModule } from 'ngx-filesize';
import { of, Subject } from 'rxjs';
import { bucketItem, MaintenanceComponent } from './maintenance.component';
import { HISTORY_ATTENTION_BYTES } from '../../service/dto/history-size';
import { UploadRow } from './upload-row';
import { sizeLabel } from '../../common/bucket-size-wording';
import { BucketExposureComponent } from './bucket-exposure.component';
import { BucketSizeComponent } from './bucket-size.component';
import { AbortOutcome, MaintenanceReport, MaintenanceService } from '../../service/maintenance.service';
import { MaintenanceResultStore } from '../../service/maintenance-result.store';
import { InFlightUploadsService } from '../../service/in-flight-uploads.service';
import { ConnectionListing, DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { spyObj } from '../../../../../testing/spy-obj';

// The real clock, not a fixed date: the component ages uploads against Date.now()
// (toRows and summarize default `now` to it), so a fixed date here goes stale.
const NOW = Date.now();
const daysAgo = (d: number) => new Date(NOW - d * 24 * 3600 * 1000).toISOString();

const cloud: S3Connection = { connectionId: 'c1', connectionName: 'Prod', accessKey: '', secretKey: '', serviceEndpoint: 'https://s3.example.com', type: ConnectionTypeEnum.cloud, owned: true };
const device: S3Connection = { connectionId: 'c2', connectionName: 'Backups', accessKey: '', secretKey: '', serviceEndpoint: 'https://s3.example.com', type: ConnectionTypeEnum.local };
const shared: S3Connection = { ...cloud, connectionId: 'c3', connectionName: 'Theirs', owned: false };
const github = { connectionId: 'g1', connectionName: 'GH', connector: 'github', account: 'a' } as any;

const report = (connectionId: string): MaintenanceReport => ({
    connectionId, checkedAt: new Date(NOW).toISOString(),
    buckets: [
        { bucket: 'media', status: 'checked', uploads: [
                { bucket: 'media', key: 'old.mp4', uploadId: 'u1', initiated: daysAgo(12) },
                { bucket: 'media', key: 'new.mp4', uploadId: 'u2', initiated: daysAgo(1) },
            ] },
        { bucket: 'logs', status: 'access-denied', message: 'Access denied' },
    ],
});

describe('MaintenanceComponent', () => {
    let fixture: ComponentFixture<MaintenanceComponent>;
    let component: MaintenanceComponent;
    let maintenance: MockedObject<MaintenanceService>;
    let connections: MockedObject<DynamicS3ConnectionService>;
    let router: MockedObject<Router>;
    let messages: MockedObject<AppMessagesService>;
    let store: MaintenanceResultStore;
    let queryConnection: string | null;

    beforeEach(async () => {
        queryConnection = null;
        maintenance = spyObj<MaintenanceService>('MaintenanceService', ['check', 'measure', 'abort', 'checkExposure']);
        connections = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['listConnections']);
        connections.listConnections.mockReturnValue(of({ connections: [cloud, device, shared, github], accountFailed: false }));
        router = spyObj<Router>('Router', ['navigate']);
        router.navigate.mockResolvedValue(true);
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showSuccess', 'showWarn']);
        store = new MaintenanceResultStore(new FakeKeyValueStorage());
        await TestBed.configureTestingModule({
            declarations: [MaintenanceComponent, BucketExposureComponent, BucketSizeComponent],
            imports: [NgxFilesizeModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: MaintenanceService, useValue: maintenance },
                { provide: DynamicS3ConnectionService, useValue: connections },
                { provide: MaintenanceResultStore, useValue: store },
                { provide: InFlightUploadsService, useValue: new InFlightUploadsService() },
                { provide: AppMessagesService, useValue: messages },
                { provide: Router, useValue: router },
                { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => queryConnection } } } },
            ],
        }).compileComponents();
    });

    function create(): void {
        fixture = TestBed.createComponent(MaintenanceComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    it('offers only the owned S3 connections in the picker', () => {
        create();

        expect(component.connections.map(c => c.connectionId)).toEqual(['c1', 'c2']);
        expect(component.selected).toBeNull();
        expect(maintenance.check).not.toHaveBeenCalled();
    });

    it('waits for the listing before saying there is no connection to check', () => {
        const listing = new Subject<ConnectionListing>();
        connections.listConnections.mockReturnValue(listing);
        const noConnections = () => fixture.nativeElement.querySelector('[data-testid="maintenance-no-connections"]');

        create();

        expect(noConnections()).toBeNull();

        listing.next({ connections: [], accountFailed: false });
        fixture.detectChanges();

        expect(noConnections()).not.toBeNull();
    });

    it('selects the connection named in ?connection=, checks it, and erases the parameter through the Router', () => {
        queryConnection = 'c2';
        maintenance.check.mockReturnValue(of(report('c2')));

        create();

        expect(component.selected?.connectionId).toBe('c2');
        expect(maintenance.check).toHaveBeenCalledWith(device);
        expect(router.navigate).toHaveBeenCalledWith([], expect.objectContaining({
            queryParams: { connection: null }, queryParamsHandling: 'merge', replaceUrl: true,
        }));
    });

    it('renders the bucket exposure card for the selected connection, without probing it', () => {
        queryConnection = 'c1';
        maintenance.check.mockReturnValue(of(report('c1')));

        create();

        expect(fixture.nativeElement.querySelector('[data-testid="maintenance-exposure"]')).not.toBeNull();
        expect(maintenance.checkExposure).not.toHaveBeenCalled();
    });

    it('has no bucket names for the size card before a check has run', () => {
        create();

        expect(component.bucketNames).toEqual([]);
    });

    it('feeds the size card the report\'s bucket names once a check completes', () => {
        queryConnection = 'c1';
        maintenance.check.mockReturnValue(of(report('c1')));

        create();

        expect(component.bucketNames).toEqual(['media', 'logs']);
        const sizeCard = fixture.debugElement.query(By.directive(BucketSizeComponent));
        expect(sizeCard).not.toBeNull();
        expect(sizeCard.componentInstance.connection).toBe(cloud);
        expect(sizeCard.componentInstance.buckets).toBe(component.bucketNames);
    });

    it('clears the size card\'s bucket names when the picker changes', () => {
        queryConnection = 'c1';
        maintenance.check.mockReturnValue(of(report('c1')));
        create();
        expect(component.bucketNames).toEqual(['media', 'logs']);
        maintenance.check.mockReturnValue(new Subject());

        component.onSelect(device);

        expect(component.bucketNames).toEqual([]);
    });

    it('turns a report into rows and tiles', () => {
        queryConnection = 'c1';
        maintenance.check.mockReturnValue(of(report('c1')));

        create();

        expect(component.rows.map(r => r.uploadId)).toEqual(['u1', 'u2']);
        expect(component.total).toBe(2);
        expect(component.stale).toBe(1);
        expect(component.bucketsFailed).toBe(1);
    });

    it('shows a scoped connection\'s keys relative to its scope root, and keeps the absolute key', () => {
        const scoped: S3Connection = { ...cloud, connectionId: 'c4', connectionName: 'Team', bucketPath: 'media/team/' };
        connections.listConnections.mockReturnValue(of({ connections: [scoped], accountFailed: false }));
        queryConnection = 'c4';
        maintenance.check.mockReturnValue(of({
            connectionId: 'c4', checkedAt: new Date(NOW).toISOString(),
            buckets: [{ bucket: 'media', status: 'checked', uploads: [
                        { bucket: 'media', key: 'team/old.mp4', uploadId: 'u1', initiated: daysAgo(12) },
                    ] }],
        } as MaintenanceReport));

        create();

        expect(component.rows[0].displayKey).toBe('old.mp4');
        expect(component.rows[0].key).toBe('team/old.mp4');
    });

    it('re-checks when the picker changes', () => {
        create();
        maintenance.check.mockReturnValue(of(report('c1')));

        component.onSelect(cloud);

        expect(maintenance.check).toHaveBeenCalledWith(cloud);
    });

    it('lets a picker change during a running check supersede it', () => {
        const subjectA = new Subject<MaintenanceReport>();
        const subjectB = new Subject<MaintenanceReport>();
        queryConnection = 'c1';
        maintenance.check.mockReturnValueOnce(subjectA).mockReturnValueOnce(subjectB);

        create();
        component.onSelect(device);

        expect(subjectA.observed).toBe(false);

        // The superseded check answers late: its report belongs to no one now.
        subjectA.next(report('c1'));

        expect(component.report).toBeNull();
        expect(component.rows).toEqual([]);

        subjectB.next(report('c2'));

        expect(component.rows.length).toBe(2);
        expect(component.selected?.connectionId).toBe('c2');
    });

    it('keeps the previous report on screen, greyed, when a check fails at the connection level', () => {
        queryConnection = 'c1';
        maintenance.check.mockReturnValue(of(report('c1')));
        create();
        maintenance.check.mockReturnValue(of({ connectionId: 'c1', checkedAt: '', buckets: [], failure: { kind: 'endpoint', message: 'Not available for cloud connections yet' } }));

        component.check();

        expect(component.rows.length).toBe(2);
        expect(component.failure?.kind).toBe('endpoint');
        expect(component.reportIsOld).toBe(true);
        // The size card's buckets are left alone too: the older report is still what the
        // rest of the page is showing, so the card keeps showing it as well.
        expect(component.bucketNames).toEqual(['media', 'logs']);
    });

    it('measures a row in place and marks a failed measure', () => {
        queryConnection = 'c1';
        maintenance.check.mockReturnValue(of(report('c1')));
        create();
        maintenance.measure.mockReturnValue(of({ partCount: 3, bytes: 3072 }));

        component.onMeasure(component.rows[0]);

        expect(component.rows[0].parts).toEqual({ partCount: 3, bytes: 3072 });

        const failing = new Subject<any>();
        maintenance.measure.mockReturnValue(failing);
        component.onMeasure(component.rows[1]);
        expect(component.rows[1].measuring).toBe(true);
        failing.error(new Error('no'));
        expect(component.rows[1].measureFailed).toBe(true);
        expect(component.rows[1].measuring).toBe(false);
    });

    it('drops aborted rows, tags refused ones, updates the stored summary and toasts once', fakeAsync(() => {
        queryConnection = 'c1';
        maintenance.check.mockReturnValue(of(report('c1')));
        create();
        const outcomes: AbortOutcome[] = [
            { upload: component.rows[0], status: 'aborted' },
            { upload: component.rows[1], status: 'refused', message: 'Access denied' },
        ];
        maintenance.abort.mockReturnValue(of(...outcomes));

        component.onAbort(component.rows);
        tick();

        expect(component.rows.map(r => r.uploadId)).toEqual(['u2']);
        expect(component.rows[0].abortFailure?.status).toBe('refused');
        expect(messages.showWarn).toHaveBeenCalledWith(expect.stringMatching(/1 upload aborted.*1 could not be aborted/), 8000);
        expect(messages.showSuccess).not.toHaveBeenCalled();
        void store.get('c1').then(summary => expect(summary?.total).toBe(1));
        tick();
    }));

    // Pins the tool names against the server's own real listing (McpServerBootE2ETest) rather than
    // trusting the copy to stay in sync by hand — `list_unfinished_uploads` was never a real
    // tool name; the server serves `list_multipart_uploads`.
    it('names the real MCP tools in the note, including the multipart-uploads listing', () => {
        queryConnection = 'c1';
        maintenance.check.mockReturnValue(of(report('c1')));
        create();

        const note = fixture.nativeElement.querySelector('[data-testid="maintenance-mcp-note"]')?.textContent ?? '';

        expect(note).toContain('list_multipart_uploads');
        expect(note).toContain('abort_unfinished_uploads');
        expect(note).toContain('check_bucket_exposure');
        expect(note).toContain('measure_bucket');
        expect(note).not.toContain('list_unfinished_uploads');
    });
    describe('the bucket list', () => {
        it('lists every bucket the check found, most urgent first, and selects the most urgent', () => {
            queryConnection = 'c1';
            maintenance.check.mockReturnValue(of(report('c1')));

            create();

            // media has a stale upload; logs could not be checked.
            expect(component.bucketItems.map(i => i.bucket)).toEqual(['media', 'logs']);
            expect(component.selectedBucket).toBe('media');
            expect(component.selectedRows.map(r => r.uploadId)).toEqual(['u1', 'u2']);
            // A bucket whose check failed needs attention as much as one with stale uploads.
            expect(component.attention).toBe(2);
            const rows = fixture.nativeElement.querySelectorAll('[data-testid="maintenance-bucket-row"]');
            expect(Array.from(rows).map((r: Element) => r.getAttribute('data-bucket'))).toEqual(['media', 'logs']);
        });

        it('shows the picked bucket and keeps it across a re-check', () => {
            queryConnection = 'c1';
            maintenance.check.mockReturnValue(of(report('c1')));
            create();

            fixture.nativeElement.querySelector('[data-testid="maintenance-bucket-row"][data-bucket="logs"]').click();
            fixture.detectChanges();

            expect(component.selectedBucket).toBe('logs');
            expect(component.selectedRows).toEqual([]);
            expect(fixture.nativeElement.querySelector('[data-testid="maintenance-bucket-failure"]')).not.toBeNull();
            expect(component.bucketMessage(component.selectedOutcome!)).toContain('access denied');

            component.check();
            fixture.detectChanges();

            expect(component.selectedBucket).toBe('logs');
        });

        it('keeps the bucket it chose when a reading landing later ranks another first', fakeAsync(() => {
            queryConnection = 'c1';
            maintenance.check.mockReturnValue(of(report('c1')));
            create();
            tick();
            expect(component.selectedBucket).toBe('media');

            // An exposure check (or another tab) stores logs as public: it goes to the top of the list.
            void store.setExposure('c1', { checkedAt: new Date(NOW).toISOString(), publicBuckets: ['logs'], checked: 2, unknown: 0 });
            tick();

            expect(component.bucketItems[0].bucket).toBe('logs');
            expect(component.selectedBucket).toBe('media');
        }));

        it('keeps the bucket on screen after an abort re-ranks it below another', fakeAsync(() => {
            queryConnection = 'c1';
            maintenance.check.mockReturnValue(of({
                connectionId: 'c1', checkedAt: new Date(NOW).toISOString(),
                buckets: [
                    { bucket: 'media', status: 'checked', uploads: [
                            { bucket: 'media', key: 'old.bin', uploadId: 'u1', initiated: daysAgo(30) },
                        ] },
                    { bucket: 'logs', status: 'checked', uploads: [
                            { bucket: 'logs', key: 'new.bin', uploadId: 'u2', initiated: daysAgo(1) },
                        ] },
                ],
            } as MaintenanceReport));
            create();
            expect(component.selectedBucket).toBe('media');
            maintenance.abort.mockReturnValue(of({ upload: component.selectedRows[0], status: 'aborted' } as any));

            component.onAbort(component.selectedRows);
            tick();

            expect(component.bucketItems[0].bucket).toBe('logs');
            expect(component.selectedBucket).toBe('media');
        }));

        it('says a checked bucket with nothing unfinished holds nothing', () => {
            queryConnection = 'c1';
            maintenance.check.mockReturnValue(of({
                connectionId: 'c1', checkedAt: new Date(NOW).toISOString(),
                buckets: [{ bucket: 'quiet', status: 'checked', uploads: [] }],
            } as MaintenanceReport));

            create();

            expect(fixture.nativeElement.querySelector('[data-testid="maintenance-empty"]')).not.toBeNull();
        });

        it('ranks a bucket the stored exposure check found public above everything else', fakeAsync(() => {
            void store.setExposure('c1', {
                checkedAt: new Date(NOW).toISOString(), publicBuckets: ['logs'], checked: 1, unknown: 0,
                verdicts: { logs: 'public' },
            });
            tick();
            queryConnection = 'c1';
            maintenance.check.mockReturnValue(of(report('c1')));

            create();
            tick();

            expect(component.bucketItems[0]).toEqual(expect.objectContaining({ bucket: 'logs', label: 'Public', tone: 'bad' }));
            expect(component.selectedBucket).toBe('logs');
            expect(component.publicCount).toBe(1);
        }));

        it('runs the upload check and the exposure check together from the header button', () => {
            queryConnection = 'c1';
            maintenance.check.mockReturnValue(of(report('c1')));
            maintenance.checkExposure.mockReturnValue(new Subject());
            create();

            fixture.nativeElement.querySelector('[data-testid="maintenance-check"]').click();

            expect(maintenance.check).toHaveBeenCalledTimes(2);
            expect(maintenance.checkExposure).toHaveBeenCalledWith(cloud, { trigger: 'page' });
        });
    });
});

describe('bucketItem', () => {
    const checked = { bucket: 'b', status: 'checked', uploads: [] } as MaintenanceReport['buckets'][number];
    const row = (stale: boolean) => ({ bucket: 'b', stale } as UploadRow);

    it('names each state, in order of urgency', () => {
        expect(bucketItem(checked, [row(true)], 'public', undefined).label).toBe('Public');
        expect(bucketItem(checked, [row(true), row(false)], 'private', undefined).label).toBe('1 stale');
        expect(bucketItem({ bucket: 'b', status: 'access-denied', message: '' } as any, [], 'private', undefined))
            .toEqual(expect.objectContaining({ label: 'Check failed', tone: 'warn' }));
        expect(bucketItem({ bucket: 'b', status: 'unsupported' } as any, [], 'private', undefined).label).toBe('Uploads not offered');
        expect(bucketItem(checked, [row(false)], 'private', undefined).label).toBe('1 unfinished');
        expect(bucketItem(checked, [], 'unknown', undefined).label).toBe('Exposure unknown');
        expect(bucketItem(checked, [], undefined, undefined).label).toBe('Exposure not checked');
        expect(bucketItem(checked, [], 'private', undefined).label).toBe('Healthy');
    });

    it('describes the size and the uploads underneath the name', () => {
        const size = { bucket: 'b', bytes: 2048, objects: 2, source: 'walk', partial: false, passes: 1, startedAt: '', measuredAt: '' } as const;
        expect(bucketItem(checked, [row(false), row(false)], 'private', size).detail)
            .toBe(`${sizeLabel(size)} · 2 unfinished uploads`);
        expect(bucketItem(checked, [], 'private', undefined).detail).toBe('Size not measured · No unfinished uploads');
    });

    it('flags a large history nothing expires, after a public bucket and stale uploads', () => {
        const history = {
            bucket: 'b', noncurrentBytes: HISTORY_ATTENTION_BYTES, noncurrentVersions: 9, deleteMarkers: 0, partial: false,
            passes: 1, startedAt: '', measuredAt: '', expiryRule: false,
        };
        expect(bucketItem(checked, [], 'private', undefined, history))
            .toEqual(expect.objectContaining({ label: 'History kept for ever', tone: 'warn' }));
        expect(bucketItem(checked, [], 'private', undefined, { ...history, expiryRule: true }).label).toBe('Healthy');
        expect(bucketItem(checked, [], 'private', undefined, { ...history, noncurrentBytes: 1024 }).label).toBe('Healthy');
        expect(bucketItem(checked, [row(true)], 'private', undefined, history).label).toBe('1 stale');
        expect(bucketItem(checked, [], 'public', undefined, history).label).toBe('Public');
    });
});
