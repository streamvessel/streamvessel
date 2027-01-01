import type { MockedObject } from 'vitest';
import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, forkJoin, of, Subject, throwError } from 'rxjs';
import { AzureConnector } from './azure.connector';
import { AzureBlobConnector } from './azure-blob.connector';
import { S3Connector } from '../s3/s3.connector';
import { AzureEmptiedFoldersService } from './azure-emptied-folders.service';
import { fakeConnector } from '../testing/fake-connector';
import { Connector } from '../connector';
import { ConnectionScope } from '../../common/connection-scope';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { S3Object } from '../../service/dto/s3-object';
import { UploadingFile } from '../../service/dto/uploading-file';
import { spyObj } from '../../../../../testing/spy-obj';

const DEVICE: ConnectionScope = { connectionId: 'device', rootId: 'logs', connector: 'azure' };
const ACCOUNT: ConnectionScope = { connectionId: 'account', rootId: 'logs', connector: 'azure', accountConnection: true };
const object: S3Object = { bucket: 'logs', key: 'a/b.txt', size: 5, lastModified: '' };

describe('AzureConnector', () => {
    let device: MockedObject<Connector>;
    let account: MockedObject<Connector>;
    let connections: MockedObject<DynamicS3ConnectionService>;
    let emptiedFolders: MockedObject<AzureEmptiedFoldersService>;
    let connector: AzureConnector;

    beforeEach(() => {
        device = fakeConnector();
        account = fakeConnector();
        const types = spyObj<ConnectionTypeResolver>('ConnectionTypeResolver', ['typeOf']);
        types.typeOf.mockImplementation(id => of(id.startsWith('device') ? ConnectionTypeEnum.local : ConnectionTypeEnum.cloud));
        connections = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['getConnection']);
        emptiedFolders = spyObj<AzureEmptiedFoldersService>('AzureEmptiedFoldersService', ['remove']);
        connector = new AzureConnector(device as unknown as AzureBlobConnector, account as unknown as S3Connector,
            types, connections, emptiedFolders, TestBed.inject(NgZone));
    });

    it('reads a device connection from Azure and an account one through the backend', async () => {
        device.listRoots.mockReturnValue(of(['here']));
        account.listRoots.mockReturnValue(of(['there']));

        expect(await firstValueFrom(connector.listRoots('device'))).toEqual(['here']);
        expect(await firstValueFrom(connector.listRoots('account'))).toEqual(['there']);

        await firstValueFrom(connector.listItems(ACCOUNT, 'a/'));
        expect(account.listItems).toHaveBeenCalledTimes(1);
        expect(device.listItems).not.toHaveBeenCalled();
    });

    it('reads, restores and deletes versions where the connection is kept', async () => {
        const ref = { key: 'x', versionId: 'v' };
        const calls: ((scope: ConnectionScope) => [string, unknown])[] = [
            scope => ['readVersioning', connector.readVersioning(scope)],
            scope => ['readVersioningFacts', connector.readVersioningFacts(scope)],
            scope => ['listVersions', connector.listVersions(scope, 'x', { keyMarker: 'x' })],
            scope => ['readVersion', connector.readVersion(scope, ref)],
            scope => ['versionStream', connector.versionStream(scope, ref)],
            scope => ['versionLink', connector.versionLink(scope, ref, 'tab')],
            scope => ['versionHead', connector.versionHead(scope, ref, 5)],
            scope => ['versionProperties', connector.versionProperties(scope, ref)],
            scope => ['restoreVersion', connector.restoreVersion(scope, ref, { versionId: 'w' })],
            scope => ['deleteVersion', connector.deleteVersion(scope, ref)],
            scope => ['restore', connector.restore(scope, 'x')],
        ];
        for (const [scope, serving, other] of [[DEVICE, device, account], [ACCOUNT, account, device]] as const) {
            for (const call of calls) {
                const [method, answer] = call(scope);
                (serving as any)[method].mockClear().mockReturnValue(of('answer'));
                (other as any)[method].mockClear();
                expect(await firstValueFrom(answer as any)).toBe('answer');
                expect((serving as any)[method]).toHaveBeenCalledTimes(1);
                expect((other as any)[method]).not.toHaveBeenCalled();
            }
        }
        expect(account.restoreVersion).toHaveBeenCalledWith(ACCOUNT, ref, { versionId: 'w' });
        expect(account.versionLink).toHaveBeenCalledWith(ACCOUNT, ref, 'tab');
    });

    it('offers the same on both, as the device connector says', () => {
        connector.capabilities();

        expect(device.capabilities).toHaveBeenCalled();
        expect(account.capabilities).not.toHaveBeenCalled();
    });

    it('shares from the device with its key and from the account through the backend', async () => {
        device.share.mockReturnValue(of({ presignedLink: 'https://device.example.test' }));
        account.share.mockReturnValue(of({ presignedLink: 'https://account.example.test' }));

        expect(await firstValueFrom(connector.share(DEVICE, 'x', 60))).toEqual({ presignedLink: 'https://device.example.test' });
        expect(await firstValueFrom(connector.share(ACCOUNT, 'x', 60))).toEqual({ presignedLink: 'https://account.example.test' });
        account.shareBatch.mockReturnValue(of({ key: 'x' }));
        expect(await firstValueFrom(connector.shareBatch(ACCOUNT, ['x'], 60))).toEqual({ key: 'x' });
        expect(device.shareBatch).not.toHaveBeenCalled();
    });

    it('has a link of its own only for an account connection', async () => {
        account.streamingUrl!.mockReturnValue(of('https://signed.example.test/x'));

        expect(await firstValueFrom(connector.streamingUrl(ACCOUNT, 'x'))).toBe('https://signed.example.test/x');
        expect(await firstValueFrom(connector.streamingUrl(DEVICE, 'x'))).toBeUndefined();
        expect(connector.signsLinks(ACCOUNT)).toBe(true);
        expect(connector.signsLinks(DEVICE)).toBe(false);
    });

    it('gives the folder address of an account connection from its row, and none when it cannot be read', async () => {
        connections.getConnection.mockReturnValueOnce(
            of({ serviceEndpoint: 'https://acct.blob.core.windows.net/' } as S3Connection));

        const addresses = await firstValueFrom(connector.locationAddresses(ACCOUNT, 'a/'));
        expect(addresses?.full.text).toBe('https://acct.blob.core.windows.net/logs/a/');

        connections.getConnection.mockReturnValueOnce(throwError(() => new Error('gone')));
        expect(await firstValueFrom(connector.locationAddresses(ACCOUNT, 'a/'))).toBeUndefined();
    });

    it('asks for the account row once for a whole breadcrumb, and again for the next one', async () => {
        const row = new Subject<S3Connection>();
        connections.getConnection.mockReturnValue(row);
        const crumbs = firstValueFrom(forkJoin([
            connector.locationAddresses(ACCOUNT, 'a/'), connector.locationAddresses(ACCOUNT, 'a/b/')]));
        row.next({ serviceEndpoint: 'https://acct.blob.core.windows.net' } as S3Connection);
        row.complete();

        expect((await crumbs).map(address => address?.root?.text)).toEqual(['logs', 'logs']);
        expect(connections.getConnection).toHaveBeenCalledTimes(1);

        connector.locationAddresses(ACCOUNT, 'a/').subscribe();
        expect(connections.getConnection).toHaveBeenCalledTimes(2);
    });

    describe('copy', () => {
        it('is the connector\'s own within one place, moves included', async () => {
            const done = { sourceObject: object, destinationObject: object, moved: true };
            account.copy.mockReturnValue(of(done));
            const other = { ...ACCOUNT, connectionId: 'account-2' };

            expect(await firstValueFrom(connector.copy(ACCOUNT, object, 'logs', 'c.txt', true, other))).toBe(done);
            expect(account.copy).toHaveBeenCalledWith(ACCOUNT, object, 'logs', 'c.txt', true, other, undefined);
            expect(account.downloadStream).not.toHaveBeenCalled();
        });

        it('goes through the browser between the device and the account', async () => {
            device.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
            let uploaded: UploadingFile | undefined;
            account.upload.mockImplementation((_scope, file) => {
                uploaded = file;
                return of({ status: 'completed', uploadingFile: file });
            });

            const result = await firstValueFrom(connector.copy(DEVICE, object, 'other', 'x/c.txt', false, ACCOUNT));

            expect(result.moved).toBe(false);
            expect(result.destinationObject).toEqual(expect.objectContaining({ bucket: 'other', key: 'x/c.txt', size: 5 }));
            expect(uploaded?.storageDescriptor.rootId).toBe('other');
            expect(uploaded?.fileHandle.file.name).toBe('c.txt');
            expect(await uploaded!.fileHandle.file.text()).toBe('hello');
            expect(account.releaseBatch).toHaveBeenCalledWith(uploaded!.batchId);
        });

        it('fails when the other end refuses the file', async () => {
            account.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
            device.upload.mockImplementation((_scope, file) =>
                of({ status: 'error', uploadingFile: file, error: new Error('refused') }));

            await expect(firstValueFrom(connector.copy(ACCOUNT, object, 'logs', 'c.txt', false, DEVICE)))
                .rejects.toThrowError('refused');
        });
    });

    describe('the folders a move emptied', () => {
        it('are removed from Azure for a device connection', async () => {
            device.removeEmptiedFolders = vi.fn(() => of(['a/'])) as any;

            expect(await firstValueFrom(connector.removeEmptiedFolders(DEVICE, ['a/', 'a/b/']))).toEqual(['a/']);
            expect(device.removeEmptiedFolders).toHaveBeenCalledWith(DEVICE, ['a/', 'a/b/']);
            expect(emptiedFolders.remove).not.toHaveBeenCalled();
        });

        it('are removed through the backend for an account one, a request after another and the deepest first', async () => {
            const folders = ['a/', ...Array.from({ length: 600 }, (_, i) => `a/${i}/`)];
            emptiedFolders.remove.mockImplementation((_scope, asked) => of(asked.filter(folder => folder === 'a/7/' || folder === 'a/')));

            expect(await firstValueFrom(connector.removeEmptiedFolders(ACCOUNT, folders))).toEqual(['a/7/', 'a/']);

            const asked = emptiedFolders.remove.mock.calls.map(([, sent]) => sent);
            expect(asked.map(sent => sent.length)).toEqual([500, 101]);
            expect(asked[1].at(-1)).toBe('a/');
        });
    });

    it('never calls a device and an account container the same', async () => {
        device.sameBucket!.mockReturnValue(of(true));

        expect(await firstValueFrom(connector.sameBucket(DEVICE, ACCOUNT))).toBe(false);
        expect(await firstValueFrom(connector.sameBucket(DEVICE, DEVICE))).toBe(true);
    });

    describe('sameBucket on the account', () => {
        const other: ConnectionScope = { ...ACCOUNT, connectionId: 'account-2' };
        const same = (one?: string, two?: string, b = other) => {
            account.sameBucket!.mockReturnValue(of(true));
            connections.getConnection.mockImplementation(id => of(
                { serviceEndpoint: id === other.connectionId ? two : one } as S3Connection));
            return firstValueFrom(connector.sameBucket(ACCOUNT, b));
        };

        it('goes by the storage account, not by the container\'s name', async () => {
            expect(await same('https://one.blob.core.windows.net', 'https://one.blob.core.windows.net/')).toBe(true);
            expect(await same('https://one.blob.core.windows.net', 'https://two.blob.core.windows.net')).toBe(false);
            expect(await same('https://one.blob.core.windows.net', 'https://one.blob.core.windows.net',
                { ...other, rootId: 'archive' })).toBe(false);
        });

        it('does not take two shared connections, whose endpoints are withheld, for one account', async () => {
            expect(await same()).toBe(false);
            expect(await same(undefined, undefined, ACCOUNT)).toBe(true);
        });

        it('says no when a row cannot be read', async () => {
            connections.getConnection.mockReturnValue(throwError(() => new Error('gone')));
            expect(await firstValueFrom(connector.sameBucket(ACCOUNT, other))).toBe(false);
        });
    });
});
