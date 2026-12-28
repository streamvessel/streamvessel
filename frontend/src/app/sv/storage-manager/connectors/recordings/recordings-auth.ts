import { defer, map, Observable, switchMap } from 'rxjs';
import { WebAuthFlow } from '../../../../service/runtime/web-auth-flow';
import { chromeExtension } from '../../../../service/target';
import { RecordingGrantKind, RecordingsConnection } from '../../service/dto/connection';
import { RecordingsApiService } from './recordings-api';

/** The provider said no on its own consent screen: nothing to report beyond "not connected". */
export class RecordingsAuthorizationDeclined extends Error {
    constructor(readonly reason: string, provider = 'Zoom') {
        super(`${provider} did not authorize the connection (${reason})`);
        this.name = 'RecordingsAuthorizationDeclined';
    }
}

/** What came back carried another attempt's state, or none: never completed. */
export class RecordingsAuthorizationMismatch extends Error {
    constructor(provider = 'Zoom') {
        super(`The answer from ${provider} did not belong to this sign-in`);
        this.name = 'RecordingsAuthorizationMismatch';
    }
}

/**
 * A recordings provider's sign-in (Zoom, Webex), which the backend runs: it mints the authorize URL
 * and a sealed state, the browser takes the user through the provider's consent and lands on our
 * own redirect, and the backend exchanges the code, refusing a completion from anyone but the user
 * who started it.
 */
export abstract class RecordingsAuthService {

    /** 'Zoom', in the errors. */
    protected abstract readonly provider: string;
    /** The extension's chromiumapp.org path, which names the provider ('zoom'). */
    protected abstract readonly extensionPath: string;

    protected constructor(private api: RecordingsApiService, private webAuthFlow: WebAuthFlow) {
    }

    /**
     * The callback this build lands on. The web registers one page (`oauth2`), the extension gets a
     * chromiumapp.org URL of its own; both must be on the backend's redirect allow list.
     */
    redirectUri(): string {
        return this.webAuthFlow.getRedirectUri(chromeExtension() ? this.extensionPath : 'oauth2');
    }

    /**
     * Asks for an authorize URL ahead of the click: Chrome opens a popup only within a few seconds
     * of a click, which a backend round trip on a slow link can outlast. The backend's state lives
     * ten minutes, so re-prepare one older than `AUTHORIZATION_FRESH_MS`.
     */
    prepare(kind: RecordingGrantKind, connectionId?: string): Observable<PreparedAuthorization> {
        return defer(() => this.api.authorize(kind, this.redirectUri(), connectionId)).pipe(
            map(authorization => ({ ...authorization, kind, connectionId, preparedAt: Date.now() })));
    }

    /**
     * Takes the user through the consent for a prepared authorization and saves the connection.
     * MUST be subscribed from the click: the web opens a popup on subscribe.
     */
    signIn(authorization: PreparedAuthorization, connectionName?: string): Observable<RecordingsConnection> {
        return this.webAuthFlow.launch(authorization.authorizeUrl, true).pipe(
            map(redirect => readRedirect(redirect, authorization.state, this.provider)),
            switchMap(({ code, state }) => this.api.complete(code, state, connectionName)),
        );
    }

    /** Both steps at once, for a caller with nothing prepared. The popup may then be blocked. */
    connect(kind: RecordingGrantKind, connectionName?: string, connectionId?: string): Observable<RecordingsConnection> {
        return this.prepare(kind, connectionId).pipe(
            switchMap(authorization => this.signIn(authorization, connectionName)));
    }
}

/** Short of the backend's ten minutes, so a prepared state is never used as it expires. */
export const AUTHORIZATION_FRESH_MS = 8 * 60_000;

export interface PreparedAuthorization {
    authorizeUrl: string;
    state: string;
    kind: RecordingGrantKind;
    connectionId?: string;
    preparedAt: number;
}

/** Whether `prepared` can still be used for this kind and connection. */
export function usable(prepared: PreparedAuthorization | undefined, kind: RecordingGrantKind,
                       connectionId: string | undefined, now = Date.now()): boolean {
    return !!prepared && prepared.kind === kind && prepared.connectionId === connectionId
        && now - prepared.preparedAt < AUTHORIZATION_FRESH_MS;
}

/** The code and state the provider put on the redirect's query, checked against the attempt's own state. */
export function readRedirect(redirect: string, expectedState: string,
                             provider = 'Zoom'): { code: string; state: string } {
    const url = new URL(redirect);
    const query = url.searchParams;
    const fragment = new URLSearchParams(url.hash.slice(1));
    const read = (name: string) => query.get(name) ?? fragment.get(name);
    const error = read('error');
    if (error) {
        throw new RecordingsAuthorizationDeclined(error, provider);
    }
    const code = read('code');
    const state = read('state');
    if (!code || !state || state !== expectedState) {
        throw new RecordingsAuthorizationMismatch(provider);
    }
    return { code, state };
}
