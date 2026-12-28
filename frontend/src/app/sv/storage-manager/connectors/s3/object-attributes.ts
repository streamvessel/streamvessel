import { ObjectAttributes } from '../../service/dto/multipart';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';

/** The server answers with HTTP header names, the AWS SDK with PascalCase. Matching one shape only
 *  drops every attribute from the other, silently. */
function header(metadata: ObjectMetadata, name: string): string | undefined {
    const wanted = name.replace(/-/g, '');
    const found = (metadata?.metadata ?? [])
        .find(entry => entry.key.toLowerCase().replace(/-/g, '') === wanted);
    const value = found?.value;
    return value === undefined || value === null || value === '' ? undefined : String(value);
}

export function objectAttributes(metadata: ObjectMetadata): ObjectAttributes {
    return {
        contentType: header(metadata, 'content-type'),
        contentLanguage: header(metadata, 'content-language'),
        cacheControl: header(metadata, 'cache-control'),
        userMetadata: Object.fromEntries(
            (metadata?.userMetadata ?? []).map(entry => [entry.key, entry.value])),
    };
}

export function contentLengthOf(metadata: ObjectMetadata): number | undefined {
    const raw = header(metadata, 'content-length');
    const size = raw === undefined ? NaN : Number(raw);
    return Number.isFinite(size) && size >= 0 ? size : undefined;
}

export function contentEncodingOf(metadata: ObjectMetadata): string | undefined {
    return header(metadata, 'content-encoding');
}

export function eTagOf(metadata: ObjectMetadata): string | undefined {
    return header(metadata, 'etag');
}

/** saveObject derives an empty object's content type from this; a folder marker has none. */
export function extensionOf(key: string): string {
    const name = key.slice(key.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1) : '';
}
