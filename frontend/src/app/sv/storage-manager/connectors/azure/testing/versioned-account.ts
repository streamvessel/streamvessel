import { AzureRequest } from '../azure-blob-client.service';
import { AzureBlobError } from '../azure-errors';

interface StoredVersion {
    id?: string;
    body: string;
    etag: string;
    tier: string;
}

/**
 * A container of an Azure account in memory, for tests: what the Blob service answers about versions, listed
 * oldest first with a page size the test picks.
 */
export class VersionedAccount {
    readonly requests: AzureRequest[] = [];
    readonly blobs = new Map<string, { current?: StoredVersion; old: StoredVersion[] }>();
    versioning = true;
    hierarchical = false;
    /** Every tier is the account's default, not a choice. */
    inferredTiers = false;
    /** A server that does not know versions: it ignores `versionid` and names none. */
    ignoresVersions = false;
    pageSize = 1000;
    private clock = 0;

    /** Writes the blob and answers its version id. */
    put(key: string, body: string, tier = 'Hot'): string | undefined {
        const blob = this.blobs.get(key) ?? { old: [] };
        if (blob.current?.id) { blob.old.push(blob.current); }
        this.clock++;
        const id = this.versioning ? `2026-12-01T10:00:${String(this.clock).padStart(2, '0')}.0000000Z` : undefined;
        blob.current = { id, body, etag: `"e${this.clock}"`, tier };
        this.blobs.set(key, blob);
        return id;
    }

    delete(key: string): void {
        const blob = this.blobs.get(key)!;
        if (blob.current?.id) { blob.old.push(blob.current); }
        blob.current = undefined;
    }

    body(key: string): string | undefined {
        return this.blobs.get(key)?.current?.body;
    }

    readonly send = async (_connectionId: string, request: AzureRequest): Promise<Response> => {
        this.requests.push(request);
        const query = request.query ?? {};
        if (query['restype'] === 'account') {
            return new Response('', { headers: { 'x-ms-is-hns-enabled': String(this.hierarchical) } });
        }
        if (query['comp'] === 'list') { return this.list(query); }
        const key = request.blob!;
        const headers = request.headers ?? {};
        if (request.method === 'PUT') { return this.copy(key, headers); }
        const wanted = this.ignoresVersions ? undefined : query['versionid'];
        const version = this.find(key, wanted);
        if (!version) { throw new AzureBlobError(404, 'BlobNotFound', 'not found'); }
        if (request.method === 'DELETE') {
            const blob = this.blobs.get(key)!;
            if (wanted) { blob.old = blob.old.filter(old => old.id !== wanted); } else { this.delete(key); }
            return new Response(null, { status: 202 });
        }
        return new Response(request.method === 'HEAD' ? null : version.body, { headers: this.headersOf(version) });
    };

    private find(key: string, id: string | undefined): StoredVersion | undefined {
        const blob = this.blobs.get(key);
        return id ? [blob?.current, ...(blob?.old ?? [])].find(version => version?.id === id) : blob?.current;
    }

    private headersOf(version: StoredVersion): Record<string, string> {
        return {
            etag: version.etag, 'content-length': String(version.body.length), 'content-type': 'text/plain',
            'x-ms-access-tier': version.tier, 'last-modified': 'Tue, 01 Dec 2026 10:00:00 GMT',
            ...(this.inferredTiers ? { 'x-ms-access-tier-inferred': 'true' } : {}),
            ...(version.id && !this.ignoresVersions ? { 'x-ms-version-id': version.id } : {}),
        };
    }

    private copy(key: string, headers: Record<string, string>): Response {
        const current = this.blobs.get(key)?.current;
        if ((headers['if-none-match'] === '*' && current) || (headers['if-match'] && headers['if-match'] !== current?.etag)) {
            throw new AzureBlobError(412, 'ConditionNotMet', 'condition');
        }
        const source = new URL(headers['x-ms-copy-source']);
        const version = this.find(decodeURIComponent(source.pathname.split('/').slice(2).join('/')),
            source.searchParams.get('versionid') ?? undefined);
        if (!version) { throw new AzureBlobError(404, 'BlobNotFound', 'not found'); }
        this.put(key, version.body, headers['x-ms-access-tier']);
        return new Response(null, { status: 202,
            headers: { ...this.headersOf(this.blobs.get(key)!.current!), 'x-ms-copy-status': 'success' } });
    }

    private list(query: Record<string, string | undefined>): Response {
        const prefix = query['prefix'] ?? '';
        const versions = query['include']?.includes('versions');
        if (versions && this.hierarchical) { throw new AzureBlobError(400, 'FeatureNotSupported', 'refused'); }
        const entries: string[] = [];
        const folders = new Set<string>();
        for (const key of [...this.blobs.keys()].filter(name => name.startsWith(prefix)).sort()) {
            const blob = this.blobs.get(key)!;
            const listed = [...(versions ? blob.old : []), ...(blob.current ? [blob.current] : [])];
            const slash = query['delimiter'] ? key.indexOf('/', prefix.length) : -1;
            if (listed.length && slash >= 0) {
                const folder = key.slice(0, slash + 1);
                if (!folders.has(folder)) { entries.push(`<BlobPrefix><Name>${folder}</Name></BlobPrefix>`); }
                folders.add(folder);
                continue;
            }
            entries.push(...listed.map(version => `<Blob><Name>${key}</Name>`
                + (versions && version.id ? `<VersionId>${version.id}</VersionId>` : '')
                + (versions && version.id && version === blob.current ? '<IsCurrentVersion>true</IsCurrentVersion>' : '')
                + '<Properties><Last-Modified>Tue, 01 Dec 2026 10:00:00 GMT</Last-Modified>'
                + `<Etag>${version.etag.replaceAll('"', '')}</Etag><Content-Length>${version.body.length}</Content-Length>`
                + `<AccessTier>${version.tier}</AccessTier></Properties></Blob>`));
        }
        const from = Number(query['marker'] ?? 0);
        const to = from + this.pageSize;
        return new Response(`<EnumerationResults><Blobs>${entries.slice(from, to).join('')}</Blobs>`
            + `<NextMarker>${to < entries.length ? to : ''}</NextMarker></EnumerationResults>`);
    }
}
