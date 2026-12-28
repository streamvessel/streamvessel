import { Injectable } from '@angular/core';
import { AnonymousProbe, ProbeAnswer } from '../anonymous-probe';

/**
 * The web build creates cloud connections only, and those are probed by the backend, so this
 * concrete never makes a request. `available` is false, and `get` still resolves
 * `{ status: 0, failure: 'blocked' }` rather than throwing, so a caller that ignores
 * `available` still cannot produce a `private` reading from a failure.
 */
@Injectable()
export class WebAnonymousProbe extends AnonymousProbe {
    readonly available = false;

    async get(_url: string, _headers?: Record<string, string>, _signal?: AbortSignal): Promise<ProbeAnswer> {
        return { status: 0, failure: 'blocked' };
    }
}
