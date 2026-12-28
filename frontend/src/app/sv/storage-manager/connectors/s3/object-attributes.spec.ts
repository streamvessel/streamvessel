import { objectAttributes, contentEncodingOf, contentLengthOf } from './object-attributes';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';

// The server answers with HTTP header names; the AWS SDK answers with its own PascalCase. Reading
// one shape only is how a device source silently loses its content type and its size.
const fromBackend: ObjectMetadata = {
    metadata: [
        { key: 'content-type', value: 'image/png' },
        { key: 'content-length', value: '2048' },
        { key: 'cache-control', value: 'max-age=60' },
    ],
    userMetadata: [{ key: 'author', value: 'alex' }],
} as ObjectMetadata;

const fromDevice: ObjectMetadata = {
    metadata: [
        { key: 'ContentType', value: 'image/png' },
        { key: 'ContentLength', value: 2048 as any },
        { key: 'CacheControl', value: 'max-age=60' },
    ],
    userMetadata: [{ key: 'author', value: 'alex' }],
} as ObjectMetadata;

describe('object attributes across the two metadata shapes', () => {

    it('reads the same attributes from either side', () => {
        expect(objectAttributes(fromDevice)).toEqual(objectAttributes(fromBackend));
    });

    it('carries the content type rather than dropping it', () => {
        expect(objectAttributes(fromDevice).contentType).toBe('image/png');
        expect(objectAttributes(fromDevice).userMetadata).toEqual({ author: 'alex' });
    });

    it('reads the size from either side', () => {
        expect(contentLengthOf(fromDevice)).toBe(2048);
        expect(contentLengthOf(fromBackend)).toBe(2048);
    });

    it('sees a stored content encoding on either side', () => {
        const gzipped = { metadata: [{ key: 'ContentEncoding', value: 'gzip' }], userMetadata: [] } as ObjectMetadata;

        expect(contentEncodingOf(gzipped)).toBe('gzip');
        expect(contentEncodingOf(fromBackend)).toBeUndefined();
    });
});
