import { Injectable } from '@angular/core';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { HostAccessService } from '../../service/host-access.service';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { userFacing } from '../../../../service/user-facing-error';
import { AzureBlobAuth, AzureBlobConnection } from '../../service/dto/connection';
import { encodePathSegments } from '../../common/encode-path-segments';
import { AzureSecretStore } from './azure-secret.store';
import { assertSecureEndpoint, azureHost, azureOrigins, normaliseEndpoint, signedResourcePath } from './azure-endpoint';
import { AZURE_API_VERSION, readOnlyBlobSas, sharedKeyAuthorization } from './azure-shared-key';
import { AzureBlobError, azureError, azureUnreachable } from './azure-errors';
import { parseErrorBody } from './azure-xml';

/** The most the app signs a link for, as S3 allows. Azure itself sets no limit. */
const MAX_SHARE_SECONDS = 7 * 24 * 60 * 60;

export interface AzureCredentials {
    accountName: string;
    endpoint: string;
    auth: AzureBlobAuth;
    /** The SAS token (no `?`) or the base64 account key. */
    secret: string;
}

/** One REST call. `container` absent addresses the service (List Containers). */
export interface AzureRequest {
    method: string;
    container?: string;
    blob?: string;
    query?: Record<string, string | undefined>;
    /** Lowercase names. */
    headers?: Record<string, string>;
    body?: Blob | string;
    signal?: AbortSignal;
}

/**
 * The one door every Azure request goes through: address and grant check, signature, error decoding.
 * Hand-written REST, because `@azure/storage-blob` pages through shared async generators, which
 * esbuild's lowering corrupts (`docs/design-notes/transfers.md`). Credentials are read per call: the
 * secret can be edited and the host grant revoked at any time.
 */
@Injectable({ providedIn: 'root' })
export class AzureBlobClientService {

    constructor(private records: CredentialsStorageService,
                private secrets: AzureSecretStore,
                private hostAccess: HostAccessService) {
    }

    async connection(connectionId: string): Promise<AzureBlobConnection> {
        const record = await this.records.get(connectionId, 'azure');
        if (!record) {
            throw new Error(`Connection '${connectionId}' is not an Azure Blob connection`);
        }
        return record as AzureBlobConnection;
    }

    async credentials(connectionId: string): Promise<AzureCredentials> {
        const connection = await this.connection(connectionId);
        const secret = await this.secrets.get(connectionId);
        if (!secret || secret.kind !== connection.auth) {
            throw new Error(`No ${connection.auth === 'sas' ? 'SAS token' : 'account key'} stored for '${connectionId}'`);
        }
        return { accountName: connection.accountName, endpoint: connection.endpoint,
                 auth: connection.auth, secret: secret.value };
    }

    /** One request on a saved connection. Rejects with `AzureBlobError` on any status from 300 up. */
    async send(connectionId: string, request: AzureRequest): Promise<Response> {
        return this.sendWith(await this.credentials(connectionId), request);
    }

    /** As `send`, with credentials in memory for the dialog's Test. Checks the host grant but never
     *  prompts for it: a prompt needs the user's gesture. */
    async sendWith(credentials: AzureCredentials, request: AzureRequest): Promise<Response> {
        assertSecureEndpoint(credentials.endpoint);
        if (!await this.hostAccess.originsGranted(azureOrigins(credentials.endpoint))) {
            throw new HostGrantDeniedError(azureHost(credentials.endpoint));
        }
        const query = definedQuery(request.query);
        const url = new URL(this.url(credentials, request.container, request.blob, query));
        const headers: Record<string, string> = {
            'x-ms-version': AZURE_API_VERSION,
            'x-ms-date': new Date().toUTCString(),
            ...(request.headers ?? {}),
        };
        const body = request.body;
        if (body !== undefined && !headers['content-type']) {
            // Always named, never left to fetch: a Blob's own type would otherwise go out unsigned.
            headers['content-type'] = 'application/octet-stream';
        }
        if (credentials.auth === 'key') {
            headers['authorization'] = await sharedKeyAuthorization(credentials.accountName, credentials.secret, {
                method: request.method,
                headers,
                contentLength: lengthOf(body),
                resourcePath: signedResourcePath(credentials.accountName, url),
                query,
            });
        }
        let response: Response;
        try {
            response = await fetch(url.toString(), {
                method: request.method,
                headers,
                body,
                signal: request.signal,
                // The browser's revalidation adds If-None-Match, which SharedKey signs, so Azure would
                // refuse it. Without one, the cache answers with an old blob.
                cache: 'no-store',
                // The signature or the token is the credential: no cookie, no browser sign-in box.
                credentials: 'omit',
                // Azure never redirects a Blob request; a redirect is something in front of it.
                redirect: 'error',
            });
        } catch (error) {
            if ((error as Error)?.name === 'AbortError') {
                throw error;
            }
            throw azureUnreachable(azureHost(credentials.endpoint));
        }
        if (response.status >= 300) {
            const text = request.method === 'HEAD' ? '' : await response.text().catch(() => '');
            throw azureError(response.status, {
                ...parseErrorBody(text),
                // HEAD has no body: Azure names the code in a header instead.
                ...(response.headers.get('x-ms-error-code') && !text
                    ? { code: response.headers.get('x-ms-error-code')! } : {}),
            });
        }
        return response;
    }

    /**
     * A link that reads one blob, for whoever has it. Signed with the account key; a SAS token signs
     * nothing, and a link must never carry it.
     */
    async shareUrl(connectionId: string, container: string, blob: string, seconds: number): Promise<string> {
        const credentials = await this.credentials(connectionId);
        if (credentials.auth !== 'key') {
            throw userFacing(new Error('This connection uses a SAS token, which cannot sign a link.'));
        }
        assertSecureEndpoint(credentials.endpoint);
        const lifetime = Math.min(seconds, MAX_SHARE_SECONDS);
        return this.url(credentials, container, blob, await readOnlyBlobSas(credentials.secret, {
            accountName: credentials.accountName, container, blob,
            expiresAt: new Date(Date.now() + lifetime * 1000),
            http: credentials.endpoint.toLowerCase().startsWith('http:'),
        }));
    }

    /** Copy Blob's source. It carries the whole SAS token where the connection has one, so it goes to
     *  Azure and never into a page or a link. */
    blobUrl(credentials: AzureCredentials, container: string, blob: string): string {
        return this.url(credentials, container, blob, {});
    }

    private url(credentials: AzureCredentials, container: string | undefined, blob: string | undefined,
                query: Record<string, string>): string {
        let url = normaliseEndpoint(credentials.endpoint) + '/';
        if (container) {
            url += encodeURIComponent(container);
            if (blob) {
                assertAddressable(blob);
                url += '/' + encodePathSegments(blob);
            }
        }
        const params = Object.keys(query)
            .map(name => `${encodeURIComponent(name)}=${encodeURIComponent(query[name])}`);
        if (credentials.auth === 'sas' && credentials.secret) {
            params.push(credentials.secret.replace(/^\?+/, ''));
        }
        return params.length ? `${url}?${params.join('&')}` : url;
    }
}

/** A URL drops such a segment, so the request would reach another blob, and be signed for it. */
function assertAddressable(blob: string): void {
    if (blob.split('/').some(segment => segment === '.' || segment === '..')) {
        throw userFacing(new AzureBlobError(400, 'InvalidBlobName',
            `“${blob}” cannot be reached from here: something in its path is named “.” or “..”.`));
    }
}

function definedQuery(query: Record<string, string | undefined> | undefined): Record<string, string> {
    const defined: Record<string, string> = {};
    for (const [name, value] of Object.entries(query ?? {})) {
        if (value !== undefined) {
            defined[name] = value;
        }
    }
    return defined;
}

function lengthOf(body: Blob | string | undefined): number {
    if (body === undefined) return 0;
    return typeof body === 'string' ? new TextEncoder().encode(body).length : body.size;
}
