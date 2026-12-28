import { Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';
import { GitHubApiService, LfsPointer } from './github-api.service';

interface BatchObject {
    actions?: { download?: { href: string } };
    error?: { code?: number; message?: string };
}

interface BatchReply {
    objects?: BatchObject[];
}

/** Where the bytes behind a Git LFS pointer live, and how to ask for them. */
@Injectable({ providedIn: 'root' })
export class GitHubLfsService {

    constructor(private api: GitHubApiService) {
    }

    /**
     * The link the content can be fetched from, signed and good for an hour. `repo` is
     * `owner/name`; `name` is only read for the message when GitHub has no content.
     */
    downloadHref(connectionId: string, repo: string, pointer: LfsPointer,
                 name: string): Observable<string> {
        return this.api.lfsBatch<BatchReply>(connectionId, repo, {
            operation: 'download',
            transfers: ['basic'],
            objects: [{ oid: bareHash(pointer.oid), size: pointer.size }],
        }).pipe(map(reply => {
            // A refusal comes back inside a 200, per object, rather than as a failed request.
            const object = reply?.objects?.[0];
            const href = object?.actions?.download?.href;
            if (!href) {
                throw refusal(name, object?.error);
            }
            return href;
        }));
    }
}

/** A hash sent with its algorithm prefix is answered with 'Object does not exist'. */
function bareHash(oid: string): string {
    return oid.slice(oid.indexOf(':') + 1);
}

/** 404 is the object GitHub does not hold. Every other code is about the request. */
function refusal(name: string, error?: { code?: number; message?: string }): Error {
    if (error && error.code !== 404) {
        const reason = error.message ? `: ${error.message}` : '';
        return new Error(`GitHub would not say where '${name}' is stored${reason}.`);
    }
    return new Error(`GitHub does not have the contents of '${name}'. The repository holds`
        + ' only a pointer to it, and the content it names is no longer stored.');
}
