import { isConnectivityError } from './connectivity-error';

describe('isConnectivityError', () => {
    it('returns true for TypeError-named errors', () => {
        expect(isConnectivityError({ name: 'TypeError' })).toBe(true);
        expect(isConnectivityError(new TypeError('boom'))).toBe(true);
    });

    it('returns true for HostNameError-named errors', () => {
        expect(isConnectivityError({ name: 'HostNameError' })).toBe(true);
    });

    it('returns false for S3 service errors', () => {
        expect(isConnectivityError({ name: 'AccessDenied' })).toBe(false);
        expect(isConnectivityError({ name: 'NoSuchBucket' })).toBe(false);
        expect(isConnectivityError({ name: 'SignatureDoesNotMatch' })).toBe(false);
        expect(isConnectivityError({ name: 'AuthorizationHeaderMalformed' })).toBe(false);
    });

    it('returns false for a plain Error', () => {
        expect(isConnectivityError(new Error('generic'))).toBe(false);
    });

    it('returns false for null/undefined/non-objects', () => {
        expect(isConnectivityError(null)).toBe(false);
        expect(isConnectivityError(undefined)).toBe(false);
        expect(isConnectivityError('a string')).toBe(false);
    });
});
