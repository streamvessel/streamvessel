import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { AnalyticsService } from '../../../service/analytics.service';
import { PackagedOriginAccessService } from '../../../service/packaged-origin-access.service';
import { S3BackendConnectionService } from '../connectors/s3/backend/s3-backend-connection.service';
import { DynamicS3ConnectionService } from './dynamic-s3-connection.service';
import { ExplorerPanesService } from './explorer-panes.service';
import { HttpErrorResponse } from '@angular/common/http';
import { AccountCopyLeftBehindError, PromoteConnectionService, UnreachableFromAccountError, UnsupportedForAccountError } from './promote-connection.service';
import { S3StateService } from './s3-state.service';
import { ConnectionTypeEnum, S3Connection } from './dto/S3Connection';
import { ConnectionCreatedUnreportedError } from './dto/CreatedConnection';
import { spyObj } from '../../../../testing/spy-obj';

describe('PromoteConnectionService', () => {

    let service: PromoteConnectionService;
    let backend: MockedObject<S3BackendConnectionService>;
    let connections: MockedObject<DynamicS3ConnectionService>;
    let state: MockedObject<S3StateService>;
    let panes: MockedObject<ExplorerPanesService>;
    let originAccess: MockedObject<PackagedOriginAccessService>;
    let analytics: MockedObject<AnalyticsService>;
    let calls: string[];

    const local = (over: Partial<S3Connection> = {}): S3Connection => ({
        connectionId: 'old',
        name: 'Photos',
        accessKey: 'AK',
        secretKey: 'SK',
        serviceEndpoint: 'https://s3.example.com',
        type: ConnectionTypeEnum.local,
        ...over,
    } as S3Connection);

    beforeEach(() => {
        calls = [];
        backend = spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['createAndReturn', 'testConnection']);
        backend.testConnection.mockImplementation(() => {
            calls.push('reach');
            return of({} as never);
        });
        connections = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['deleteConnection']);
        state = spyObj<S3StateService>('S3StateService', ['copyConnectionState']);
        panes = spyObj<ExplorerPanesService>('ExplorerPanesService', ['rewriteConnectionId']);
        originAccess = spyObj<PackagedOriginAccessService>('PackagedOriginAccessService', ['ensureOrigins']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackConnectionPromote']);

        backend.createAndReturn.mockImplementation(() => {
            calls.push('create');
            return of({ connection: local({ connectionId: 'new', type: ConnectionTypeEnum.cloud }),
                corsOutcomes: [] });
        });
        state.copyConnectionState.mockImplementation(() => {
            calls.push('copy');
            return Promise.resolve();
        });
        panes.rewriteConnectionId.mockImplementation(() => void calls.push('panes'));
        connections.deleteConnection.mockImplementation(() => {
            calls.push('delete');
            return of('old');
        });
        originAccess.ensureOrigins.mockResolvedValue(true);

        TestBed.configureTestingModule({
            providers: [
                PromoteConnectionService,
                { provide: S3BackendConnectionService, useValue: backend },
                { provide: DynamicS3ConnectionService, useValue: connections },
                { provide: S3StateService, useValue: state },
                { provide: ExplorerPanesService, useValue: panes },
                { provide: PackagedOriginAccessService, useValue: originAccess },
                { provide: AnalyticsService, useValue: analytics },
            ],
        });
        service = TestBed.inject(PromoteConnectionService);
    });

    it('refuses a connection carrying settings the account cannot hold, naming them', async () => {
        const error = await firstValueFrom(service.promote(local({ bucketList: 'a,b' })))
            .then(() => null, (e: UnsupportedForAccountError) => e);

        expect(error instanceof UnsupportedForAccountError).toBe(true);
        expect(error.fields).toEqual(['a saved bucket list']);
        expect(backend.createAndReturn).not.toHaveBeenCalled();
        expect(connections.deleteConnection).not.toHaveBeenCalled();
    });

    it('stops without creating anything when backend access is refused', async () => {
        originAccess.ensureOrigins.mockResolvedValue(false);

        await expect(firstValueFrom(service.promote(local()))).rejects.toThrow();

        expect(backend.createAndReturn).not.toHaveBeenCalled();
        expect(connections.deleteConnection).not.toHaveBeenCalled();
    });

    it('hands back what the buckets said about their CORS rules', async () => {
        const outcomes = [{ bucket: 'photos', status: 'FAILED' as const, error: 'AccessDenied' }];
        backend.createAndReturn.mockReturnValue(of({
            connection: local({ connectionId: 'new', type: ConnectionTypeEnum.cloud }), corsOutcomes: outcomes
        }));

        const promoted = await firstValueFrom(service.promote(local()));

        expect(promoted.corsOutcomes).toEqual(outcomes);
    });

    it('sends the connection without its device id, and asks for the CORS rules web uploads need', async () => {
        await firstValueFrom(service.promote(local({ bucketPath: 'photos/2024', corsAllowed: false })));

        const sent = vi.mocked(backend.createAndReturn).mock.lastCall[0];
        expect(sent.connectionId).toBeFalsy();
        expect(sent.corsAllowed).toBe(true);
        expect(sent.bucketPath).toBe('photos/2024');
    });

    it('says the account copy exists when the device copy could not be removed', async () => {
        connections.deleteConnection.mockReturnValue(throwError(() => new Error('storage is full')));

        const error = await firstValueFrom(service.promote(local()))
            .then(() => null, (e: unknown) => e);

        expect(error instanceof AccountCopyLeftBehindError).toBe(true);
        // Named, so a caller can carry on with the copy that does exist.
        expect((error as AccountCopyLeftBehindError).created?.connectionId).toBeTruthy();
    });

    // The server made the connection; only its answer was too old to name it.
    it('says the same when the server did not report what it created', async () => {
        backend.createAndReturn.mockReturnValue(throwError(() => new ConnectionCreatedUnreportedError()));

        const error = await firstValueFrom(service.promote(local()))
            .then(() => null, (e: unknown) => e);

        expect(error instanceof AccountCopyLeftBehindError).toBe(true);
        expect(connections.deleteConnection).not.toHaveBeenCalled();
    });

    it('says the same when the saved state could not be copied over', async () => {
        state.copyConnectionState.mockReturnValue(Promise.reject(new Error('quota')));

        const error = await firstValueFrom(service.promote(local()))
            .then(() => null, (e: unknown) => e);

        expect(error instanceof AccountCopyLeftBehindError).toBe(true);
        expect(connections.deleteConnection).not.toHaveBeenCalled();
    });

    it('copies the saved state onto the new connection before deleting the old one', async () => {
        await firstValueFrom(service.promote(local()));

        expect(state.copyConnectionState).toHaveBeenCalledWith('old', 'new');
        expect(calls).toEqual(['reach', 'create', 'copy', 'panes', 'delete']);
    });

    // A device connection may point at storage only this computer can reach.
    it('will not move storage the server cannot reach, and keeps the device copy', async () => {
        backend.testConnection.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 400 })));

        const error = await firstValueFrom(service.promote(local()))
            .then(() => null, (e: unknown) => e);

        expect(error instanceof UnreachableFromAccountError).toBe(true);
        expect(backend.createAndReturn).not.toHaveBeenCalled();
        expect(connections.deleteConnection).not.toHaveBeenCalled();
    });

    it('re-points open panes at the new connection and reports the move', async () => {
        const promoted = await firstValueFrom(service.promote(local()));

        expect(promoted.connection.connectionId).toBe('new');
        expect(panes.rewriteConnectionId).toHaveBeenCalledWith('old', 'new');
        expect(analytics.trackConnectionPromote).toHaveBeenCalledTimes(1);
    });

    // The device copy goes away as part of the move, and reporting that as a deletion makes
    // every move read as someone abandoning a connection.
    it('removes the device copy as part of the move, not as a deletion', async () => {
        await firstValueFrom(service.promote(local()));

        expect(connections.deleteConnection).toHaveBeenCalledWith('old', { partOfMove: true });
    });

    it('keeps the device connection when the server refuses to create the account one', async () => {
        backend.createAndReturn.mockReturnValue(throwError(() => new Error('nope')));

        const error = await firstValueFrom(service.promote(local())).then(() => null, (e: unknown) => e);

        expect(error instanceof Error).toBe(true);
        expect(error instanceof AccountCopyLeftBehindError).toBe(false);
        expect(state.copyConnectionState).not.toHaveBeenCalled();
        expect(connections.deleteConnection).not.toHaveBeenCalled();
    });
});
