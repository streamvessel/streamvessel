import { parseBucketPath } from '@stream-vessel/s3-endpoint-kit';
import { AzureBlobConnection } from '../../service/dto/connection';
import type { S3Connection } from '../../service/dto/S3Connection';

/** An Azure row comes in S3's columns: the access key is the account, the bucket path the container. */
export function withAzureFields(row: S3Connection): S3Connection {
    if ((row.connector as string) !== 'azure') {
        return row;
    }
    const { bucket } = parseBucketPath(row.bucketPath);
    const azure: Pick<AzureBlobConnection, 'accountName' | 'endpoint' | 'container'> = {
        accountName: row.accessKey, endpoint: row.serviceEndpoint, ...(bucket ? { container: bucket } : {}),
    };
    return { ...row, ...azure };
}
