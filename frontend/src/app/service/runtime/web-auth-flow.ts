import { Observable } from 'rxjs';

export abstract class WebAuthFlow {
    /**
     * The callback URL, under a path the caller's own OAuth authority registered:
     * Google matches Drive's `oauth2` exactly, the server allowlists the bare form.
     */
    abstract getRedirectUri(path?: string): string;
    /** Delivers the redirect in the zone it was launched from on every target (`inSubscribersZone`). */
    abstract launch(authUrl: string, interactive: boolean): Observable<string>;
}
