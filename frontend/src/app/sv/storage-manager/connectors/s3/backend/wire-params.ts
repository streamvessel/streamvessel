import { ConnectionScope } from '../../../common/connection-scope';

/**
 * The scope's query-string projection. Named rather than spread, for two reasons: the API calls
 * `rootId` "bucket", and the scope also carries client-only fields (the caller's access level)
 * that must never reach a request.
 */
export function scopeParams(sd: ConnectionScope): Record<string, string> {
    const params: Record<string, string> = { connectionId: sd.connectionId, bucket: sd.rootId };
    if (sd.rootPrefix) {
        params['rootPrefix'] = sd.rootPrefix;
    }
    return params;
}
