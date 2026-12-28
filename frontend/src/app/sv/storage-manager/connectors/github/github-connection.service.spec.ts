import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { GitHubConnectionService } from './github-connection.service';
import { GitHubApiService } from './github-api.service';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { GitHubConnection, isS3Connection } from '../../service/dto/connection';
import { spyObj } from '../../../../../testing/spy-obj';

describe('GitHubConnectionService', () => {
    let service: GitHubConnectionService;
    let store: CredentialsStorageService;
    let api: MockedObject<GitHubApiService>;
    let analytics: MockedObject<AnalyticsService>;

    beforeEach(() => {
        api = spyObj<GitHubApiService>('GitHubApiService', ['get']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackGithubConnected']);

        TestBed.configureTestingModule({
            providers: [
                GitHubConnectionService,
                // The real store over an in-memory fake, so the written record is read
                // back through the same code the connections list uses.
                CredentialsStorageService,
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: GitHubApiService, useValue: api },
                { provide: AnalyticsService, useValue: analytics },
            ],
        });
        service = TestBed.inject(GitHubConnectionService);
        store = TestBed.inject(CredentialsStorageService);
    });

    it('reads the signed-in login', async () => {
        api.get.mockReturnValue(of({ login: 'octocat' }));

        expect(await firstValueFrom(service.login('pending'))).toBe('octocat');
        expect(api.get).toHaveBeenCalledWith('pending', '/user');
    });

    it('writes a record that reads back as GitHub, not as S3', async () => {
        const id = await firstValueFrom(service.create('My repos', 'octocat'));

        const saved = await store.get(id);
        expect(saved).toEqual(expect.objectContaining({
            connectionId: id,
            connectionName: 'My repos',
            connector: 'github',
            account: 'octocat',
            type: ConnectionTypeEnum.local,
        }));
        expect(isS3Connection(saved)).toBe(false);
    });

    // The device tab filters on `type !== cloud`, so a record without one would still
    // list — but the export filter and the type resolver both read it.
    it('lists the new record among all connections', async () => {
        const id = await firstValueFrom(service.create('My repos', 'octocat'));

        expect((await store.getAll()).map(c => c.connectionId)).toEqual([id]);
    });

    it('gives each connection its own id', async () => {
        const first = await firstValueFrom(service.create('One', 'octocat'));
        const second = await firstValueFrom(service.create('Two', 'octocat'));

        expect(first).not.toBe(second);
        expect((await store.getAll()).length).toBe(2);
    });

    it('reports the connection once it is written, not before', async () => {
        await firstValueFrom(service.create('My repos', 'octocat'));

        expect(analytics.trackGithubConnected).toHaveBeenCalledTimes(1);
    });

    // Signing a connection in again can land on a different login, and the row shows it.
    describe('after signing in again', () => {

        it('records the login the connection now belongs to', async () => {
            const id = await firstValueFrom(service.create('My repos', 'octocat'));

            await service.setAccountIfPresent(id, 'hubot');

            expect((await store.get(id) as GitHubConnection).account).toBe('hubot');
        });

        it('leaves the name and the id where they were', async () => {
            const id = await firstValueFrom(service.create('My repos', 'octocat'));

            await service.setAccountIfPresent(id, 'hubot');

            const saved = await store.get(id);
            expect(saved.connectionName).toBe('My repos');
            expect(saved.connectionId).toBe(id);
        });

        it('creates nothing for an id it does not hold', async () => {
            await service.setAccountIfPresent('missing', 'hubot');

            expect(await store.getAll()).toEqual([]);
        });
    });

    it('writes nothing until someone subscribes', async () => {
        service.create('My repos', 'octocat');
        await Promise.resolve();

        expect(await store.getAll()).toEqual([]);
        expect(analytics.trackGithubConnected).not.toHaveBeenCalled();
    });

    // The guard is what stops a GitHub login being spliced onto an S3 record, which would
    // leave that connection carrying a stray account field.
    it('leaves a connection that is not GitHub alone', async () => {
        await store.put('s3-1', { connectionId: 's3-1', connectionName: 'Bucket',
            connector: 's3', accessKey: 'a', secretKey: 'b' } as any);

        expect(await service.setAccountIfPresent('s3-1', 'hubot')).toBe(false);
        expect((await store.get('s3-1') as any).account).toBeUndefined();
    });
});
