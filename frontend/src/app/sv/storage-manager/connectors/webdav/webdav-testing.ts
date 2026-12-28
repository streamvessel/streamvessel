/**
 * Fixture builders shared by the WebDAV specs. Not a spec itself.
 *
 * Hrefs are written the way a real server sends them — absolute from the domain root and
 * percent-encoded — because that is the shape the connector has to survive.
 */
export interface DavEntry {
    href: string;
    isFolder: boolean;
    size?: number;
    lastmod?: string;
}

/** A `d:`-prefixed multistatus, the shape Nextcloud sends. */
export function multistatus(entries: DavEntry[]): string {
    const body = entries.map(e => `
 <d:response>
  <d:href>${e.href}</d:href>
  <d:propstat><d:prop>
    <d:getlastmodified>${e.lastmod ?? 'Mon, 15 Sep 2026 10:00:00 GMT'}</d:getlastmodified>
    ${e.isFolder
        ? '<d:resourcetype><d:collection/></d:resourcetype>'
        : `<d:getcontentlength>${e.size ?? 0}</d:getcontentlength><d:resourcetype/>`}
  </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
 </d:response>`).join('');
    return `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${body}
</d:multistatus>`;
}

export function davResponse(xml: string): Response {
    return new Response(xml, {
        status: 207, headers: { 'Content-Type': 'application/xml; charset=utf-8' },
    });
}
