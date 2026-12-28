import { Injectable } from '@angular/core';
import { STSClient, AssumeRoleCommand, AssumeRoleCommandInput } from '@aws-sdk/client-sts';
import { S3Connection } from '../../../service/dto/S3Connection';
import { buildServiceUrl, defaultStsEndpoint, stsSigningRegion } from '@stream-vessel/s3-endpoint-kit';

export interface CachedCredentials {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken: string;
    expiration: Date;
}

@Injectable({
    providedIn: 'root'
})
export class StsService {

    private static readonly REFRESH_BUFFER_MS = 5 * 60 * 1000; // 5 minutes

    private cache = new Map<string, CachedCredentials>();

    async getCredentials(connection: S3Connection, stsClient?: STSClient): Promise<CachedCredentials> {
        // Only use cache when connectionId is present; transient connections always call STS
        if (connection.connectionId) {
            const cached = this.cache.get(connection.connectionId);
            if (cached && !this.isNearExpiry(cached)) {
                return cached;
            }
        }

        const client = stsClient ?? this.createStsClient(connection);
        const credentials = await this.assumeRole(client, connection);
        if (connection.connectionId) {
            this.cache.set(connection.connectionId, credentials);
        }
        return credentials;
    }

    clearCache(connectionId: string): void {
        this.cache.delete(connectionId);
    }

    private createStsClient(connection: S3Connection): STSClient {
        // Raw, the SDK's `new URL(...)` throws on the scheme-less host the endpoint fields accept.
        const endpoint = buildServiceUrl(connection.stsEndpoint) || defaultStsEndpoint(connection.serviceEndpoint);
        return new STSClient({
            region: stsSigningRegion(endpoint, connection.serviceEndpoint, connection.region),
            endpoint,
            credentials: {
                accessKeyId: connection.accessKey,
                secretAccessKey: connection.secretKey
            }
        });
    }

    private async assumeRole(client: STSClient, connection: S3Connection): Promise<CachedCredentials> {
        const input: AssumeRoleCommandInput = {
            // Off AWS a role is optional: MinIO's AssumeRole takes none (see usesAssumeRole).
            RoleArn: connection.roleArn?.trim() || undefined,
            RoleSessionName: `streamvessel-${Date.now()}`,
        };

        if (connection.externalId) {
            input.ExternalId = connection.externalId;
        }

        const command = new AssumeRoleCommand(input);
        const response = await client.send(command);

        if (!response.Credentials) {
            throw new Error('STS AssumeRole response did not include credentials');
        }

        if (!response.Credentials.AccessKeyId || !response.Credentials.SecretAccessKey
            || !response.Credentials.SessionToken || !response.Credentials.Expiration) {
            throw new Error('STS AssumeRole credentials are incomplete');
        }

        return {
            accessKeyId: response.Credentials.AccessKeyId,
            secretAccessKey: response.Credentials.SecretAccessKey,
            sessionToken: response.Credentials.SessionToken,
            expiration: response.Credentials.Expiration
        };
    }

    private isNearExpiry(credentials: CachedCredentials): boolean {
        return credentials.expiration.getTime() - Date.now() < StsService.REFRESH_BUFFER_MS;
    }
}
