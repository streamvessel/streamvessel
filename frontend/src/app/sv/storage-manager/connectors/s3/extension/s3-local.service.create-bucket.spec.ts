import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { S3Client } from '@aws-sdk/client-s3';
import { HttpRequest, HttpResponse } from '@smithy/protocol-http';
import { S3LocalService } from './s3-local.service';
import { S3ClientService } from './s3-client.service';
import { CredentialsStorageService } from '../../../service/credentials-storage.service';
import { AnonymousProbe } from '../../../../../service/runtime/anonymous-probe';
import { BucketRegionCacheService } from './bucket-region-cache.service';
import { S3Connection } from '../../../service/dto/S3Connection';
import { spyObj } from '../../../../../../testing/spy-obj';

/**
 * Over a real S3Client with only the network faked: the SDK adds a LocationConstraint of its
 * own in middleware, so asserting on the command's input would pass while the wire differed.
 */
describe('S3LocalService.createBucket', () => {
    let service: S3LocalService;
    let clients: MockedObject<S3ClientService>;
    let cache: MockedObject<BucketRegionCacheService>;
    let sent: HttpRequest[];
    let built: {
        endpoint: string;
        region: string;
    }[];
    let answer: () => HttpResponse;

    const connection = (over: Partial<S3Connection>): S3Connection => ({
        connectionId: 'c1', connectionName: 'c', accessKey: 'AKIA', secretKey: 'secret',
        serviceEndpoint: '', pathStyle: false, ...over,
    } as S3Connection);

    beforeEach(() => {
        sent = [];
        built = [];
        answer = () => new HttpResponse({ statusCode: 200, headers: {}, body: new Uint8Array() });
        clients = spyObj<S3ClientService>('S3ClientService', ['resolveCredentials', 'createS3Client', 'signingClient']);
        clients.resolveCredentials.mockResolvedValue({ accessKey: 'AKIA', secretKey: 'secret', sessionToken: undefined });
        clients.createS3Client.mockImplementation((accessKeyId, secretAccessKey, endpoint, region, pathStyle) => {
            built.push({ endpoint, region: region as string });
            const client = new S3Client({
                region, credentials: { accessKeyId, secretAccessKey },
                ...(endpoint && { endpoint }), forcePathStyle: pathStyle, maxAttempts: 1,
            });
            client.config.requestHandler = {
                handle: async (request: HttpRequest) => {
                    sent.push(request);
                    return { response: answer() };
                },
            } as any;
            return client;
        });
        // Which client signs, and its correction, are S3ClientService's (its own spec); here it is
        // built for the region asked.
        clients.signingClient.mockImplementation((conn: S3Connection, creds: any, _bucket: string, region: string, retries: number) => clients.createS3Client(creds.accessKey, creds.secretKey, conn.serviceEndpoint, region, conn.pathStyle, retries));
        cache = spyObj<BucketRegionCacheService>('BucketRegionCacheService', ['set', 'get']);
        cache.set.mockResolvedValue();

        TestBed.configureTestingModule({
            providers: [
                S3LocalService,
                { provide: S3ClientService, useValue: clients },
                { provide: CredentialsStorageService, useValue: {} },
                { provide: AnonymousProbe, useValue: {} },
                { provide: BucketRegionCacheService, useValue: cache },
            ],
        });
        service = TestBed.inject(S3LocalService);
    });

    const body = (request: HttpRequest) => (request.body ?? '').toString();

    it('places a bucket in the region asked for when the connection names no endpoint', async () => {
        const created = await firstValueFrom(service.createBucket(connection({ region: 'us-west-2' }), 'fresh', 'eu-west-1'));

        expect(built[0]).toEqual({ endpoint: '', region: 'eu-west-1' });
        expect(sent[0].method).toBe('PUT');
        expect(sent[0].hostname).toContain('eu-west-1');
        expect(body(sent[0])).toContain('<LocationConstraint>eu-west-1</LocationConstraint>');
        expect(created).toEqual({ name: 'fresh', region: 'eu-west-1', cors: null });
        expect(cache.set).toHaveBeenCalledWith('c1', 'fresh', 'eu-west-1');
    });

    // The only host the connection reaches, and the one region it could open a bucket in.
    it('keeps a named AWS endpoint, FIPS included, and the region it names', async () => {
        await firstValueFrom(service.createBucket(connection({ serviceEndpoint: 'https://s3-fips.us-east-2.amazonaws.com' }), 'fresh', 'eu-west-1'));

        expect(built[0]).toEqual({ endpoint: 'https://s3-fips.us-east-2.amazonaws.com', region: 'us-east-2' });
        expect(sent[0].hostname).toContain('s3-fips.us-east-2.amazonaws.com');
        expect(body(sent[0])).toContain('<LocationConstraint>us-east-2</LocationConstraint>');
    });

    it('names no constraint for us-east-1, which refuses one', async () => {
        await firstValueFrom(service.createBucket(connection({}), 'fresh', 'us-east-1'));

        expect(body(sent[0])).not.toContain('LocationConstraint');
    });

    it('falls back to the connection\'s region when none is asked', async () => {
        await firstValueFrom(service.createBucket(connection({ region: 'ap-south-1' }), 'fresh'));

        expect(built[0].region).toBe('ap-south-1');
        expect(body(sent[0])).toContain('<LocationConstraint>ap-south-1</LocationConstraint>');
    });

    it('sends no constraint off AWS when none is asked, though the SDK would add the client\'s region', async () => {
        await firstValueFrom(service.createBucket(connection({ serviceEndpoint: 'http://127.0.0.1:4566', region: 'eu-central-1', pathStyle: true }), 'fresh'));

        expect(built[0], 'the provider\'s own endpoint and region').toEqual({
            endpoint: 'http://127.0.0.1:4566', region: 'eu-central-1',
        });
        expect(sent[0].path, 'path-style, at the provider\'s own host').toMatch(/^\/fresh\/?$/);
        expect(sent[0].hostname).toBe('127.0.0.1');
        expect(body(sent[0])).not.toContain('LocationConstraint');
        expect(cache.set).not.toHaveBeenCalled();
    });

    it('sends a region asked off AWS as given, an R2 location hint among them', async () => {
        const created = await firstValueFrom(service.createBucket(connection({ serviceEndpoint: 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com', region: 'auto' }), 'fresh', 'weur'));

        expect(built[0].region, 'signed as the connection\'s region').toBe('auto');
        expect(body(sent[0])).toContain('<LocationConstraint>weur</LocationConstraint>');
        expect(created.region).toBe('weur');
        expect(cache.set).not.toHaveBeenCalled();
    });

    // A custom endpoint with no typed region starts where its host says, and is corrected like
    // every other device call; a typed region is the user's and is used as typed.
    it('starts a custom endpoint with no typed region from the region its host names', async () => {
        await firstValueFrom(service.createBucket(connection({ serviceEndpoint: 'https://s3api-eu-cz-1.runpod.io', pathStyle: true }), 'fresh'));

        expect(clients.signingClient).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'fresh', 'eu-cz-1', 0);
        expect(built[0].region).toBe('eu-cz-1');
    });

    it('uses a region typed on a custom endpoint as typed', async () => {
        await firstValueFrom(service.createBucket(connection({ serviceEndpoint: 'https://s3api-eu-cz-1.runpod.io', pathStyle: true, region: 'us-east-1' }), 'fresh'));

        expect(clients.signingClient).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'fresh', 'us-east-1', 0);
        expect(built[0].region).toBe('us-east-1');
    });

    it('passes the provider\'s refusal on with its code', async () => {
        answer = () => new HttpResponse({
            statusCode: 409, headers: { 'content-type': 'application/xml' },
            body: new TextEncoder().encode('<Error><Code>BucketAlreadyExists</Code><Message>taken</Message></Error>'),
        });

        await expect(firstValueFrom(service.createBucket(connection({}), 'taken'))).rejects.toEqual(expect.objectContaining({ name: 'BucketAlreadyExists' }));
        expect(cache.set).not.toHaveBeenCalled();
    });
});
