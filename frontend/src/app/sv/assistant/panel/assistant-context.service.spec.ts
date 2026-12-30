import { TestBed } from '@angular/core/testing';
import { Subject, throwError, of } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { Connection, ConnectionTypeEnum } from '../../storage-manager/service/dto/connection';
import { vi } from 'vitest';
import { DynamicS3ConnectionService } from '../../storage-manager/service/dynamic-s3-connection.service';
import { AssistantContextService, CONNECTIONS_RETRY_MS } from './assistant-context.service';
import { assistantHostProviders, FakeExplorer, fakeExplorer } from './assistant-testing';

describe('AssistantContextService', () => {
    function context(explorer: FakeExplorer): AssistantContextService {
        TestBed.configureTestingModule({ providers: [...assistantHostProviders(explorer), AssistantContextService] });
        const service = TestBed.inject(AssistantContextService);
        service.refresh();
        return service;
    }

    it('reads the focused pane: connection, bucket, folder and selection', () => {
        const service = context(fakeExplorer({ selected: ['2024/a.jpg'] }));
        expect(service.place()).toEqual({
            state: 'ready', connectionName: 'Main', owned: true, selectionCount: 1,
            view: { connectionId: 'c-1', bucket: 'photos', prefix: '2024/' },
        });
        expect(service.runView()).toEqual({ connectionId: 'c-1', bucket: 'photos', prefix: '2024/', selectedKeys: ['2024/a.jpg'] });
    });

    // Ids are absolute already: a scoped connection's root is in them, never added again.
    it('names a scoped connection\'s folder and selection as the explorer holds them', () => {
        expect(context(fakeExplorer({ rootPrefix: 'team/', prefix: 'team/docs/', selected: ['team/docs/a.txt'] })).runView()).toEqual(
            { connectionId: 'c-1', bucket: 'photos', prefix: 'team/docs/', selectedKeys: ['team/docs/a.txt'] });
    });

    it('names a scoped connection\'s root folder before the pane has moved', () => {
        const place = context(fakeExplorer({ rootPrefix: 'team', prefix: '' })).place();
        expect(place.state === 'ready' && place.view.prefix).toBe('team/');
    });

    it('names the connection\'s root in the tree-table, which shows the bucket from there', () => {
        const service = context(fakeExplorer({ prefix: '2024/' }));
        service.treeTable = true;
        service.refresh();
        expect(service.place()).toEqual(expect.objectContaining({ view: expect.objectContaining({ prefix: '' }) }));
    });

    it('sends at most 100 selected keys', () => {
        const selected = Array.from({ length: 150 }, (_, i) => `k${i}`);
        const service = context(fakeExplorer({ selected }));
        expect(service.runView().selectedKeys.length).toBe(100);
        const place = service.place();
        expect(place.state === 'ready' && place.selectionCount).toBe(150);
    });

    it('names a folder inside an archive by the folder that holds it', () => {
        const place = context(fakeExplorer({ prefix: 'backups/2024.zip!/inner/' })).place();
        expect(place.state === 'ready' && place.view.prefix).toBe('backups/');
    });

    it('works on nothing without a bucket, or on a connector it cannot read', () => {
        expect(context(fakeExplorer({ bucket: null })).place().state).toBe('no-bucket');
        TestBed.resetTestingModule();
        expect(context(fakeExplorer({ connector: 'zoom', connectionName: 'Meetings' })).place())
            .toEqual({ state: 'unsupported', connectionName: 'Meetings' });
    });

    it('works on an Azure container', () => {
        expect(context(fakeExplorer({ connector: 'azure' })).place().state).toBe('ready');
    });

    it('changes only when what it shows does', () => {
        const service = context(fakeExplorer());
        const first = service.place();
        service.refresh();
        expect(service.place()).toBe(first);
    });

    describe('in a packaged app', () => {
        const savedTarget = environment.target;
        beforeEach(() => { Object.assign(environment, { target: 'desktop' }); });
        afterEach(() => { Object.assign(environment, { target: savedTarget }); });

        /** The place before the connection list has come, and after it came holding `listed`. */
        function places(listed: Partial<Connection>[]) {
            const list = new Subject<Connection[]>();
            TestBed.configureTestingModule({
                providers: [...assistantHostProviders(fakeExplorer()), AssistantContextService,
                    { provide: DynamicS3ConnectionService, useValue: { getConnections: () => list } }],
            });
            const service = TestBed.inject(AssistantContextService);
            service.refresh();
            service.refresh();
            const before = service.place();
            const sentBefore = service.runView();
            list.next(listed as Connection[]);
            list.complete();
            return { before, sentBefore, after: service.place() };
        }

        it('sends nothing of a device connection, known as one or not yet', () => {
            const { before, sentBefore, after } = places(
                [{ connectionId: 'c-1', connectionName: 'Laptop', type: ConnectionTypeEnum.local }]);
            expect(before.state).toBe('unsupported');
            expect(sentBefore).toBeNull();
            expect(after).toEqual({ state: 'unsupported', connectionName: 'Laptop' });
        });

        it('works on an account connection once the list names it', () => {
            const { before, after } = places([{ connectionId: 'c-1', connectionName: 'Main', type: ConnectionTypeEnum.cloud }]);
            expect(before.state).toBe('unsupported');
            expect(after.state).toBe('ready');
        });

        // The account's half of the list could not be read: the server decides.
        it('works on a connection the list leaves out', () => {
            expect(places([]).after.state).toBe('ready');
        });
    });

    it('reads the connections again a while after a read failed', () => {
        let reads = 0;
        TestBed.configureTestingModule({
            providers: [...assistantHostProviders(fakeExplorer()), AssistantContextService, {
                provide: DynamicS3ConnectionService, useValue: {
                    getConnections: () => ++reads === 1
                        ? throwError(() => new Error('offline'))
                        : of([{ connectionId: 'c-1', connectionName: 'Main', owned: false }]),
                },
            }],
        });
        const service = TestBed.inject(AssistantContextService);
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now);
        service.refresh();
        service.refresh();
        expect(reads).toBe(1);
        expect(service.owns('c-1')).toBeNull();
        vi.spyOn(Date, 'now').mockReturnValue(now + CONNECTIONS_RETRY_MS);
        service.refresh();
        expect(reads).toBe(2);
        expect(service.owns('c-1')).toBe(false);
    });
});
