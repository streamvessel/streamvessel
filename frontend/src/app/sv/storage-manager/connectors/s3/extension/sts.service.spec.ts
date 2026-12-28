import type { Mock } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { StsService } from './sts.service';
import { S3Connection, ConnectionTypeEnum } from '../../../service/dto/S3Connection';
import { AssumeRoleCommand } from '@aws-sdk/client-sts';

describe('StsService', () => {
    let service: StsService;
    let mockSend: Mock;
    let mockStsClient: any;

    const baseConnection: S3Connection = {
        connectionId: 'test-conn-1',
        connectionName: 'Test',
        accessKey: 'AKIAIOSFODNN7EXAMPLE',
        secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        serviceEndpoint: 's3.amazonaws.com',
        type: ConnectionTypeEnum.local,
        assumeRole: true,
        roleArn: 'arn:aws:iam::123456789012:role/TestRole',
        externalId: 'ext-id-123'
    };

    const mockStsResponse = {
        Credentials: {
            AccessKeyId: 'ASIATEMP123',
            SecretAccessKey: 'tempSecret456',
            SessionToken: 'sessionToken789',
            Expiration: new Date(Date.now() + 3600 * 1000) // 1 hour from now
        }
    };

    beforeEach(() => {
        mockSend = vi.fn().mockReturnValue(Promise.resolve(mockStsResponse));
        mockStsClient = { send: mockSend };

        TestBed.configureTestingModule({});
        service = TestBed.inject(StsService);
    });

    it('should be created', () => {
        expect(service).toBeTruthy();
    });

    it('should call STS AssumeRole and return temporary credentials', async () => {
        const result = await service.getCredentials(baseConnection, mockStsClient);

        expect(mockSend).toHaveBeenCalledTimes(1);
        expect(result.accessKeyId).toBe('ASIATEMP123');
        expect(result.secretAccessKey).toBe('tempSecret456');
        expect(result.sessionToken).toBe('sessionToken789');
        expect(result.expiration).toEqual(mockStsResponse.Credentials.Expiration);
    });

    it('should include externalId when provided', async () => {
        await service.getCredentials(baseConnection, mockStsClient);

        const command = vi.mocked(mockSend).mock.calls[0][0] as AssumeRoleCommand;
        expect(command.input.ExternalId).toBe('ext-id-123');
    });

    it('should not include externalId when not provided', async () => {
        const connectionWithoutExtId: S3Connection = {
            ...baseConnection,
            connectionId: 'test-conn-no-ext',
            externalId: undefined
        };

        await service.getCredentials(connectionWithoutExtId, mockStsClient);

        const command = vi.mocked(mockSend).mock.calls[0][0] as AssumeRoleCommand;
        expect(command.input.ExternalId).toBeUndefined();
    });

    it('should generate session name with streamvessel- prefix', async () => {
        await service.getCredentials(baseConnection, mockStsClient);

        const command = vi.mocked(mockSend).mock.calls[0][0] as AssumeRoleCommand;
        expect(command.input.RoleSessionName).toMatch(/^streamvessel-\d+$/);
    });

    it('should cache credentials and return cached on second call', async () => {
        const first = await service.getCredentials(baseConnection, mockStsClient);
        const second = await service.getCredentials(baseConnection, mockStsClient);

        expect(mockSend).toHaveBeenCalledTimes(1);
        expect(second).toBe(first);
    });

    it('should refresh credentials when within 5 minutes of expiry', async () => {
        const nearExpiryResponse = {
            Credentials: {
                AccessKeyId: 'ASIATEMP_OLD',
                SecretAccessKey: 'tempSecretOld',
                SessionToken: 'sessionTokenOld',
                Expiration: new Date(Date.now() + 2 * 60 * 1000) // 2 minutes from now
            }
        };

        const refreshedResponse = {
            Credentials: {
                AccessKeyId: 'ASIATEMP_NEW',
                SecretAccessKey: 'tempSecretNew',
                SessionToken: 'sessionTokenNew',
                Expiration: new Date(Date.now() + 3600 * 1000) // 1 hour from now
            }
        };

        mockSend.mockReturnValueOnce(Promise.resolve(nearExpiryResponse)).mockReturnValueOnce(Promise.resolve(refreshedResponse));

        const first = await service.getCredentials(baseConnection, mockStsClient);
        expect(first.accessKeyId).toBe('ASIATEMP_OLD');

        const second = await service.getCredentials(baseConnection, mockStsClient);
        expect(second.accessKeyId).toBe('ASIATEMP_NEW');
        expect(mockSend).toHaveBeenCalledTimes(2);
    });

    it('should cache per connection ID', async () => {
        const connection2: S3Connection = {
            ...baseConnection,
            connectionId: 'test-conn-2',
            roleArn: 'arn:aws:iam::123456789012:role/OtherRole'
        };

        const response2 = {
            Credentials: {
                AccessKeyId: 'ASIATEMP_CONN2',
                SecretAccessKey: 'secret2',
                SessionToken: 'token2',
                Expiration: new Date(Date.now() + 3600 * 1000)
            }
        };

        mockSend.mockReturnValueOnce(Promise.resolve(mockStsResponse)).mockReturnValueOnce(Promise.resolve(response2));

        const result1 = await service.getCredentials(baseConnection, mockStsClient);
        const result2 = await service.getCredentials(connection2, mockStsClient);

        expect(result1.accessKeyId).toBe('ASIATEMP123');
        expect(result2.accessKeyId).toBe('ASIATEMP_CONN2');
        expect(mockSend).toHaveBeenCalledTimes(2);
    });

    it('should clear cached credentials for a connection', async () => {
        await service.getCredentials(baseConnection, mockStsClient);
        expect(mockSend).toHaveBeenCalledTimes(1);

        service.clearCache('test-conn-1');

        await service.getCredentials(baseConnection, mockStsClient);
        expect(mockSend).toHaveBeenCalledTimes(2);
    });

    it('should accept connection with custom stsEndpoint', async () => {
        const customEndpointConn = {
            ...baseConnection,
            stsEndpoint: 'https://minio.example.com:9000'
        };
        const expiration = new Date(Date.now() + 3600000);
        mockSend.mockResolvedValue({
            Credentials: {
                AccessKeyId: 'ASIA_TEMP_KEY',
                SecretAccessKey: 'temp_secret',
                SessionToken: 'temp_token',
                Expiration: expiration
            }
        });

        const result = await service.getCredentials(customEndpointConn, mockStsClient);
        expect(result.accessKeyId).toBe('ASIA_TEMP_KEY');
    });

    // The SDK parses the endpoint with `new URL(...)`, which throws before any network I/O on
    // the scheme-less host the storage endpoint field teaches users to type — and the failure
    // then reads as an STS host that never answered.
    // AWS's global STS signs as us-east-1; MinIO and Ceph check against their own region.
    it("signs as us-east-1 for AWS's STS whatever the connection's region", async () => {
        const client = service['createStsClient']({ ...baseConnection, region: 'eu-central-1' });
        expect(await client.config.region()).toBe('us-east-1');
    });

    it("signs as the connection's region for a server's own STS", async () => {
        const minio = { ...baseConnection, serviceEndpoint: 'minio.example.com:9000', roleArn: '', region: 'eu-central-1' };
        const client = service['createStsClient'](minio);
        expect(await client.config.region()).toBe('eu-central-1');
        expect((await client.config.endpoint()).hostname).toBe('minio.example.com');
        expect(await service['createStsClient']({ ...minio, region: '' }).config.region()).toBe('us-east-1');
    });

    it("signs a regional STS endpoint for its own region", async () => {
        const client = service['createStsClient']({ ...baseConnection, stsEndpoint: 'sts.eu-west-1.amazonaws.com', region: 'us-east-1' });
        expect(await client.config.region()).toBe('eu-west-1');
    });

    it('sends no RoleArn when none is set (MinIO takes none)', async () => {
        await service.getCredentials({ ...baseConnection, connectionId: undefined, serviceEndpoint: 'minio.example.com:9000', roleArn: '' }, mockStsClient);
        const command = vi.mocked(mockSend).mock.lastCall[0] as AssumeRoleCommand;
        expect(command.input.RoleArn).toBeUndefined();
    });

    it('normalizes a scheme-less STS endpoint before the SDK parses it', async () => {
        const client = service['createStsClient']({ ...baseConnection, stsEndpoint: 'sts.mycompany.local' });

        const endpoint = await client.config.endpoint();

        expect(endpoint.protocol).toBe('https:');
        expect(endpoint.hostname).toBe('sts.mycompany.local');
    });

    it('should throw if STS response has no Credentials', async () => {
        mockSend.mockReturnValue(Promise.resolve({}));
        await expect(service.getCredentials(baseConnection, mockStsClient)).rejects.toThrowError('STS AssumeRole response did not include credentials');
    });
});
