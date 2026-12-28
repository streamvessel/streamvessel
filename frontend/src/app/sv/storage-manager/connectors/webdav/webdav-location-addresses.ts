import { encodePathSegments } from '../../common/encode-path-segments';
import { LocationAddresses } from '../location-addresses';

/**
 * A WebDAV folder as the URL a client opens, each name encoded; its path under the base URL;
 * and the base URL, which is the server address the user typed. The URL is joined as
 * `WebDavClientService.urlFor` joins the ones it requests; keep the two in step. `baseUrl` is stored without a
 * trailing slash (`normaliseBaseUrl`), and `folderId` is the absolute, trailing-slashed path.
 */
export function webDavLocationAddresses(baseUrl: string, folderId: string): LocationAddresses {
    return {
        full: { text: `${baseUrl}/${encodePathSegments(folderId)}`, label: 'Copy URL' },
        ...(folderId ? { key: { text: folderId, label: 'Copy folder path' } } : {}),
        root: { text: baseUrl, label: 'Copy server address' },
    };
}
