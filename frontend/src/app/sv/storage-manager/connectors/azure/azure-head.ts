import { ConnectionScope } from '../../common/connection-scope';
import { AzureBlobClientService } from './azure-blob-client.service';
import { AzureBlobError } from './azure-errors';

/** The blob's properties, or undefined where there is none. */
export async function headBlob(client: AzureBlobClientService, scope: ConnectionScope, key: string,
                               query?: Record<string, string>): Promise<Response | undefined> {
    try {
        return await client.send(scope.connectionId, {
            method: 'HEAD', container: scope.rootId, blob: key, ...(query ? { query } : {}),
        });
    } catch (error) {
        if ((error as AzureBlobError)?.status === 404) {
            return undefined;
        }
        throw error;
    }
}
