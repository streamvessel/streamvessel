/**
 * CORS / network failure: fetch `TypeError`, or `S3LocalService`'s `HostNameError` remap.
 * Pre-filter for `HostAccessService.recoverMissingGrant`.
 *
 * Deliberately not in @stream-vessel/s3-endpoint-kit: `HostNameError` is a name S3LocalService
 * invents, so the package would carry a hidden dependency on this app.
 */
export function isConnectivityError(err: any): boolean {
    return err?.name === 'TypeError' || err?.name === 'HostNameError';
}
