import { FormControl } from '@angular/forms';
import { getProviderTemplate } from '@stream-vessel/s3-endpoint-kit';
import { endpointValidatorsFor, providerOfConnection } from './connection-provider';

describe('providerOfConnection', () => {
    it('does not mis-select AWS for a host merely containing "amazonaws.com"', () => {
        expect(providerOfConnection({ serviceEndpoint: 'https://notamazonaws.com' })).toBe('other');
        expect(providerOfConnection({ serviceEndpoint: 'https://s3.eu-west-1.amazonaws.com' })).toBe('aws');
    });
    it('selects do_spaces for digitaloceanspaces.com hosts', () => {
        expect(providerOfConnection({ serviceEndpoint: 'https://nyc3.digitaloceanspaces.com' })).toBe('do_spaces');
    });
    it('selects r2 for r2.cloudflarestorage.com hosts', () => {
        expect(providerOfConnection({ serviceEndpoint: 'https://abcdef0123456789abcdef0123456789.r2.cloudflarestorage.com' })).toBe('r2');
    });
    it('selects b2 for backblazeb2.com hosts', () => {
        expect(providerOfConnection({ serviceEndpoint: 'https://s3.us-west-001.backblazeb2.com' })).toBe('b2');
    });
    it('selects wasabi for wasabisys.com hosts', () => {
        expect(providerOfConnection({ serviceEndpoint: 'https://s3.wasabisys.com' })).toBe('wasabi');
    });
    it('respects an explicitly stored provider field', () => {
        expect(providerOfConnection({ provider: 'b2', serviceEndpoint: '' })).toBe('b2');
    });
    it('ignores a stored provider the app no longer knows', () => {
        expect(providerOfConnection({ provider: 'gone', serviceEndpoint: 'https://s3.wasabisys.com' })).toBe('wasabi');
    });
    it('returns aws when no endpoint and no provider', () => {
        expect(providerOfConnection({ serviceEndpoint: '' })).toBe('aws');
        expect(providerOfConnection(null)).toBe('aws');
    });
});

describe('endpointValidatorsFor', () => {
    const errorsOf = (providerId: 'aws' | 'r2', value: string) => new FormControl(value, endpointValidatorsFor(getProviderTemplate(providerId))).errors;

    it('lets AWS leave the endpoint blank', () => {
        expect(errorsOf('aws', '')).toBeNull();
    });
    it('requires an endpoint of every other provider', () => {
        expect(errorsOf('r2', '')).toEqual({ required: true });
    });
    it('validates the endpoint either way', () => {
        expect(errorsOf('aws', 'ftp://s3.amazonaws.com')).not.toBeNull();
        expect(errorsOf('r2', 'ftp://example.com')).not.toBeNull();
    });
});
