import { TestBed } from '@angular/core/testing';
import { CredentialsStorageService } from './credentials-storage.service';
import { KeyValueStorage } from '../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../service/runtime/testing/fake-key-value-storage';
import { DriveConnection } from './dto/connection';
import { S3Connection } from './dto/S3Connection';

describe('CredentialsStorageService', () => {
    let service: CredentialsStorageService;

    const s3: S3Connection = {
        connectionId: 's1', connectionName: 'n', accessKey: 'AK', secretKey: 'SK',
        serviceEndpoint: 'e',
    };
    const drive: DriveConnection = {
        connectionId: 'd1', connectionName: 'd', connector: 'drive',
        account: 'a@b.c', grantedRootIds: ['folder1'],
    };

    let storage: FakeKeyValueStorage;

    beforeEach(() => {
        storage = new FakeKeyValueStorage();
        TestBed.configureTestingModule({
            providers: [
                CredentialsStorageService,
                { provide: KeyValueStorage, useValue: storage },
            ],
        });
        service = TestBed.inject(CredentialsStorageService);
    });

    it('round-trips a Drive record with its connector and fields intact', async () => {
        await service.put(drive.connectionId, drive);
        const read = await service.get(drive.connectionId, 'drive') as DriveConnection;
        expect(read.connector).toBe('drive');
        expect(read.grantedRootIds).toEqual(['folder1']);
    });

    // The request-signing guard. S3LocalService and FileUploadService read through
    // get(), not getAll(), and hand the result straight to getS3Client().
    it('does not return a Drive record to a caller asking for s3', async () => {
        await service.put(drive.connectionId, drive);
        expect(await service.get(drive.connectionId, 's3')).toBeNull();
    });

    it('omits a Drive record from an s3 getAll', async () => {
        await service.put(s3.connectionId, s3);
        await service.put(drive.connectionId, drive);
        expect((await service.getAll('s3')).map(c => c.connectionId)).toEqual(['s1']);
    });

    // Zero migration: nothing has ever written the field, so every existing record
    // reads back as s3.
    it('reads a record with no connector as s3', async () => {
        await service.put(s3.connectionId, s3);
        expect(await service.get(s3.connectionId, 's3')).toBeTruthy();
        expect((await service.getAll('s3')).length).toBe(1);
    });

    // A folder copy asks for the same two records once per object, and every read is a round
    // trip to the extension's storage inside the Angular zone: a change detection pass each.
    describe('reads served from memory', () => {
        it('reads a record from the store once, then serves it from memory', async () => {
            await service.put(s3.connectionId, s3);
            const reads = vi.spyOn(storage, 'get');

            await service.getS3(s3.connectionId);
            await service.get(s3.connectionId);
            await service.getS3(s3.connectionId);

            expect(reads).toHaveBeenCalledTimes(1);
        });

        it('remembers a miss too', async () => {
            const reads = vi.spyOn(storage, 'get');

            expect(await service.get('nobody')).toBeNull();
            expect(await service.get('nobody')).toBeNull();

            expect(reads).toHaveBeenCalledTimes(1);
        });

        it('forgets a record the store reports changed from elsewhere', async () => {
            await service.put(s3.connectionId, s3);
            await service.getS3(s3.connectionId);

            const renamed = { ...s3, connectionName: 'renamed' };
            storage.store.set('S3C_' + s3.connectionId, renamed);
            storage.changes$.next({ key: 'S3C_' + s3.connectionId, value: renamed });

            expect((await service.getS3(s3.connectionId)).connectionName).toBe('renamed');
        });

        it('serves its own writes and removals', async () => {
            await service.put(s3.connectionId, s3);
            await service.getS3(s3.connectionId);

            await service.put(s3.connectionId, { ...s3, connectionName: 'renamed' });
            expect((await service.getS3(s3.connectionId)).connectionName).toBe('renamed');

            await service.remove(s3.connectionId);
            expect(await service.getS3(s3.connectionId)).toBeNull();
        });

        it('hands out a copy, so an edit to one read is not the next read', async () => {
            await service.put(s3.connectionId, s3);

            const first = await service.getS3(s3.connectionId);
            first.connectionName = 'edited';

            expect((await service.getS3(s3.connectionId)).connectionName).toBe('n');
        });
    });

    it('getS3 returns a typed S3Connection', async () => {
        await service.put(s3.connectionId, s3);
        expect((await service.getS3(s3.connectionId)).accessKey).toBe('AK');
    });
    // The sign-in lives beside the record on purpose, so removing the record alone would
    // leave a credential behind with nothing pointing at it.
    it('forgets the sign-in stored beside a record it removes', async () => {
        await service.put('c1', { connectionName: 'g', connector: 'github', account: 'octocat' });
        await storage.set('GHT_c1', { accessToken: 'gho_1' });

        await service.remove('c1');

        expect(await storage.get('GHT_c1')).toBeUndefined();
    });

});
