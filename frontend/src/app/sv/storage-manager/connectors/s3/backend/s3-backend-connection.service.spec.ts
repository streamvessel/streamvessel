import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { S3BackendConnectionService } from './s3-backend-connection.service';
import { environment } from '../../../../../../environments/environment';
import { SKIP_RETRY } from '../../../../../interceptors/http-context-tokens';
import { ConnectionCreatedUnreportedError, CreatedConnection } from '../../../service/dto/CreatedConnection';
import { CorsOutcome } from '../../../service/dto/CorsOutcome';
import { S3Connection } from '../../../service/dto/S3Connection';
import { backendOrigin } from '../../../../../service/backend-url';

describe('S3BackendConnectionService', () => {
    let service: S3BackendConnectionService;
    let httpMock: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [S3BackendConnectionService],
        });
        service = TestBed.inject(S3BackendConnectionService);
        httpMock = TestBed.inject(HttpTestingController);
    });

    afterEach(() => httpMock.verify());

    describe('createAndReturn', () => {
        it('reports the connection the server made, with the id it minted', () => {
            let created: CreatedConnection;
            service.createAndReturn({ connectionName: 'moved' } as S3Connection)
                .subscribe(result => created = result);

            httpMock.expectOne('/be/api/s3/connections')
                .flush({ connection: { connectionId: 'server-1', connectionName: 'moved' }, corsOutcomes: [] });

            expect(created.connection.connectionId).toBe('server-1');
        });

        // A repeat would mint a second account connection, and the first would be orphaned.
        it('is never retried, because creating twice cannot be undone', () => {
            service.createAndReturn({ connectionName: 'moved' } as S3Connection).subscribe({ error: () => { } });

            const request = httpMock.expectOne('/be/api/s3/connections');

            expect(request.request.context.get(SKIP_RETRY)).toBe(true);
            request.flush({ connection: { connectionId: 'server-1' }, corsOutcomes: [] });
        });

        // Whoever moved the connection has to hear that a bucket refused its CORS rule.
        it('carries the CORS outcomes back with it', () => {
            let created: CreatedConnection;
            service.createAndReturn({ connectionName: 'moved' } as S3Connection)
                .subscribe(result => created = result);

            httpMock.expectOne('/be/api/s3/connections').flush({
                connection: { connectionId: 'server-1' },
                corsOutcomes: [{ bucket: 'photos', status: 'FAILED', error: 'AccessDenied' }],
            });

            expect(created.corsOutcomes).toEqual([{ bucket: 'photos', status: 'FAILED', error: 'AccessDenied' }]);
        });

        // A backend older than the response change answers the bare outcome array. It made the
        // connection all the same, which is what the caller has to be told.
        it('says the connection was made but not reported, rather than inventing an id', () => {
            let failed: unknown;
            service.createAndReturn({ connectionName: 'moved' } as S3Connection)
                .subscribe({ error: err => failed = err });

            httpMock.expectOne('/be/api/s3/connections').flush([]);

            expect(failed instanceof ConnectionCreatedUnreportedError).toBe(true);
        });
    });

    describe('createConnection', () => {

        // A create that lands and then times out on the way back leaves a connection the user
        // never sees, and a second one when it is sent again.
        it('is never retried', () => {
            service.createConnection({ connectionName: 'by hand' } as S3Connection).subscribe();

            const request = httpMock.expectOne('/be/api/s3/connections');

            expect(request.request.context.get(SKIP_RETRY)).toBe(true);
            request.flush([]);
        });
        const failed: CorsOutcome[] = [{ bucket: 'photos', status: 'FAILED', error: 'AccessDenied' }];

        // The response names the connection it made.
        it('reports the CORS outcomes and the id alongside the created connection', () => {
            let reported: {
                corsOutcomes: CorsOutcome[];
                connectionId?: string;
            };
            service.createConnection({ connectionName: 'new' } as S3Connection)
                .subscribe(result => reported = result);

            httpMock.expectOne('/be/api/s3/connections')
                .flush({ connection: { connectionId: 'abc', connectionName: 'new' }, corsOutcomes: failed });

            expect(reported).toEqual({ corsOutcomes: failed, connectionId: 'abc' });
        });

        // A web bundle can outlive a backend deploy in either direction. Unlike createAndReturn,
        // this must not throw — the connection was still made, just too old to name.
        it('still reports a bare outcome array with no id, which an older backend answers with', () => {
            let reported: {
                corsOutcomes: CorsOutcome[];
                connectionId?: string;
            };
            let failedWith: unknown;
            service.createConnection({ connectionName: 'new' } as S3Connection)
                .subscribe({ next: result => reported = result, error: err => failedWith = err });

            httpMock.expectOne('/be/api/s3/connections').flush(failed);

            expect(reported).toEqual({ corsOutcomes: failed, connectionId: undefined });
            expect(failedWith).toBeUndefined();
        });

        it('reports no outcomes when the response carries none, but still reports the id', () => {
            let reported: {
                corsOutcomes: CorsOutcome[];
                connectionId?: string;
            };
            service.createConnection({ connectionName: 'new' } as S3Connection)
                .subscribe(result => reported = result);

            httpMock.expectOne('/be/api/s3/connections')
                .flush({ connection: { connectionId: 'abc' } });

            expect(reported).toEqual({ corsOutcomes: [], connectionId: 'abc' });
        });
    });

    it('asks for shared connections only when the caller opts in', () => {
        service.getConnections(true).subscribe();
        httpMock.expectOne('/be/api/s3/connections?include=shared').flush([]);
    });

    it('does not ask by default, so routing and the welcome guard still count owned connections', () => {
        service.getConnections().subscribe();
        httpMock.expectOne('/be/api/s3/connections').flush([]);
    });

    it('does not ask when the flag is off, whatever the caller wants', () => {
        const original = environment.features.RECEIVE_SHARED_CONNECTIONS;
        environment.features.RECEIVE_SHARED_CONNECTIONS = 'off';
        try {
            service.getConnections(true).subscribe();
            httpMock.expectOne('/be/api/s3/connections').flush([]);
        }
        finally {
            // Karma reads environment.ts directly — leaving this mutated corrupts later specs.
            environment.features.RECEIVE_SHARED_CONNECTIONS = original;
        }
    });

    it('asks on the extension target too, where granting stays off', () => {
        const original = environment.target;
        (environment as any).target = 'extension';
        try {
            service.getConnections(true).subscribe();
            httpMock.expectOne(backendOrigin() + '/be/api/s3/connections?include=shared').flush([]);
        }
        finally {
            (environment as any).target = original;
        }
    });

    it('asks even where nobody may grant', () => {
        const original = environment.features.CONNECTION_SHARING;
        environment.features.CONNECTION_SHARING = 'off';
        try {
            service.getConnections(true).subscribe();
            httpMock.expectOne('/be/api/s3/connections?include=shared').flush([]);
        }
        finally {
            environment.features.CONNECTION_SHARING = original;
        }
    });

    describe('createBucket', () => {
        it('posts the name and region to the connection\'s buckets, and is never retried', () => {
            let created;
            service.createBucket('c1', { name: 'fresh', region: 'eu-west-1' }).subscribe(answer => created = answer);

            const request = httpMock.expectOne('/be/api/s3/connections/c1/buckets');
            expect(request.request.method).toBe('POST');
            expect(request.request.body).toEqual({ name: 'fresh', region: 'eu-west-1' });
            // A create S3 took whose answer was lost would retry into BucketAlreadyOwnedByYou.
            expect(request.request.context.get(SKIP_RETRY)).toBe(true);
            request.flush({ name: 'fresh', region: 'eu-west-1', cors: null });

            expect(created).toEqual({ name: 'fresh', region: 'eu-west-1', cors: null });
        });

        it('sends no region where none was asked', () => {
            service.createBucket('c1', { name: 'fresh' }).subscribe();

            const request = httpMock.expectOne('/be/api/s3/connections/c1/buckets');
            expect(request.request.body).toEqual({ name: 'fresh' });
            request.flush({ name: 'fresh', cors: null });
        });
    });
});
