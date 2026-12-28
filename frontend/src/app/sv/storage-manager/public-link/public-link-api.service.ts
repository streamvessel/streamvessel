import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable, map } from 'rxjs';
import { backendBase, publicServerOrigin } from '../../../service/backend-url';
import { tabStorage } from '../../../service/tab-storage';

/** A link as its owner sees it (the server's `PublicLinkDto`). `key` is absolute; a folder's ends in '/'. */
export interface PublicLink {
    id: string;
    connectionId: string;
    bucket: string;
    key: string;
    folder: boolean;
    token: string;
    passwordProtected: boolean;
    createdAt: string;
    expiresAt: string | null;
    /** How many people added it to their account. */
    addedCount: number;
}

export function linkIsFor(link: Pick<PublicLink, 'bucket' | 'key' | 'folder'>, bucket: string,
                          item: { id: string; isFolder: boolean }): boolean {
    return link.bucket === bucket && link.key === item.id && link.folder === item.isFolder;
}

/** Where an added link now lives: one of the visitor's shared connections. */
export interface AddedPublicLink {
    connectionId: string;
    bucket: string;
    keyPrefix: string;
    /** The visitor owns the link, so it is already their own connection. */
    owned: boolean;
}

export interface CreatePublicLink {
    connectionId: string;
    bucket: string;
    key: string;
    folder: boolean;
    /** Null for a link that lives until it is revoked. */
    expiresInDays: number | null;
    password?: string;
}

/** What a visitor learns; the name and size stay behind a password until it is given. */
export interface PublicLinkInfo {
    name: string | null;
    folder: boolean;
    size: number | null;
    lastModified: string | null;
    expiresAt: string | null;
    passwordRequired: boolean;
    /** Whether MCP works on the folder once added: its tools reach S3 alone. Absent from an older backend, which published S3 alone. */
    mcp?: boolean | null;
}

/** One row of a shared folder, relative to it: a sub-folder's path ends in '/'. */
export interface PublicItem {
    path: string;
    folder: boolean;
    size: number | null;
    lastModified: string | null;
}

export interface PublicListPage {
    items: PublicItem[];
    nextContinuationToken: string | null;
}

/** The refusals the visitor endpoints answer with, as `{ error }`. */
export type PublicLinkError = 'not_found' | 'expired' | 'password_required' | 'wrong_password' | 'too_many_attempts'
    | 'file_link' | 'already_shared';

/** How every link page writes a moment: to the minute, since a link expires on one, never to the second. */
export const LINK_DATE_FORMAT = 'MMM d, y, h:mm a';

const GRANT_HEADER = 'X-Link-Grant';
const GRANT_STORAGE_PREFIX = 'sv_public_link_grant:';

/**
 * Where a visitor opens a link. Always the web app: a packaged build's own pages are no address
 * anyone else can open, so it hands out its server's.
 */
export function publicLinkUrl(token: string): string {
    return `${publicServerOrigin()}/p/${encodeURIComponent(token)}`;
}

/** The refusal code in a visitor endpoint's error, or undefined for anything else. */
export function publicLinkError(err: unknown): PublicLinkError | undefined {
    const body = (err as { error?: { error?: unknown } })?.error;
    return typeof body?.error === 'string' ? body.error as PublicLinkError : undefined;
}

/**
 * The owner's endpoints (`/be/api/public-links`) and the visitor's (`/be/public/links/<token>`).
 * The visitor's are outside `/be/api`, so a 401 there (a password still to give) never sends
 * anyone to sign in. The grant a password buys is kept for the tab, so a reload does not ask again.
 */
@Injectable({ providedIn: 'root' })
export class PublicLinkApiService {

    private readonly grants = new Map<string, string>();

    constructor(private http: HttpClient) {
    }

    // ---- the owner's side ----

    create(request: CreatePublicLink): Observable<PublicLink> {
        return this.http.post<PublicLink>(this.ownerRoute(), request);
    }

    list(connectionId?: string): Observable<PublicLink[]> {
        return this.http.get<PublicLink[]>(this.ownerRoute(), connectionId ? { params: { connectionId } } : {});
    }

    /** Adds a folder link to the signed-in caller's account, as a read-only shared connection. */
    add(token: string): Observable<AddedPublicLink> {
        return this.http.post<AddedPublicLink>(`${this.ownerRoute()}/added`, { token }, { headers: this.grantHeaders(token) });
    }

    revoke(id: string): Observable<void> {
        return this.http.delete<void>(`${this.ownerRoute()}/${encodeURIComponent(id)}`);
    }

    // ---- the visitor's side ----

    info(token: string): Observable<PublicLinkInfo> {
        return this.http.get<PublicLinkInfo>(this.visitorRoute(token), { headers: this.grantHeaders(token) });
    }

    unlock(token: string, password: string): Observable<void> {
        return this.http.post<{ grant: string }>(`${this.visitorRoute(token)}/unlock`, { password })
            .pipe(map(({ grant }) => this.keepGrant(token, grant)));
    }

    listFolder(token: string, path: string, continuationToken?: string): Observable<PublicListPage> {
        const params: Record<string, string> = { path };
        if (continuationToken) { params['continuationToken'] = continuationToken; }
        return this.http.get<PublicListPage>(`${this.visitorRoute(token)}/list`,
            { params, headers: this.grantHeaders(token) });
    }

    /** A short-lived link to the shared file (`path` empty) or to a file in the shared folder. */
    fileUrl(token: string, path: string, inline = false): Observable<string> {
        const params: Record<string, string> = { path };
        if (inline) { params['inline'] = 'true'; }
        return this.http.get<{ url: string }>(`${this.visitorRoute(token)}/file`,
            { params, headers: this.grantHeaders(token) }).pipe(map(({ url }) => url));
    }

    private ownerRoute(): string {
        return `${backendBase()}/api/public-links`;
    }

    private visitorRoute(token: string): string {
        return `${backendBase()}/public/links/${encodeURIComponent(token)}`;
    }

    private grantHeaders(token: string): HttpHeaders {
        const grant = this.grantOf(token);
        return grant ? new HttpHeaders({ [GRANT_HEADER]: grant }) : new HttpHeaders();
    }

    private keepGrant(token: string, grant: string): void {
        if (!grant) { return; }
        this.grants.set(token, grant);
        tabStorage.set(GRANT_STORAGE_PREFIX + token, grant);
    }

    private grantOf(token: string): string | undefined {
        return this.grants.get(token) ?? tabStorage.get(GRANT_STORAGE_PREFIX + token) ?? undefined;
    }
}
