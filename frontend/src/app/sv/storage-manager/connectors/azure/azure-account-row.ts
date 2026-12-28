import { parseBucketPath } from '@stream-vessel/s3-endpoint-kit';
import { AzureBlobConnection } from '../../service/dto/connection';
import type { S3Connection } from '../../service/dto/S3Connection';

/**
 * The backend keeps an Azure connection in the S3 columns: the account name as the access key, the
 * container as the bucket path. This adds the Azure names to such a row and returns any other as it is.
 */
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
