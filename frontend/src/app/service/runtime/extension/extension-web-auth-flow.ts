import { Injectable, NgZone } from '@angular/core';
import { defer, Observable } from 'rxjs';
import { WebAuthFlow } from '../web-auth-flow';
import { inSubscribersZone } from '../../../utils/zone';

@Injectable()
export class ExtensionWebAuthFlow extends WebAuthFlow {
    constructor(private zone: NgZone) {
        super();
    }

    getRedirectUri(path = ''): string {
        return chrome.identity.getRedirectURL(path);
    }

    // The callback form: the promise overload only exists from Chrome 106. zone.js does not
    // patch chrome.*, so the result is delivered inside the Angular zone explicitly.
    launch(authUrl: string, interactive: boolean): Observable<string> {
        return defer(() => new Promise<string>((resolve, reject) => {
            chrome.identity.launchWebAuthFlow({ url: authUrl, interactive }, redirectUrl => {
                const failure = chrome.runtime.lastError;
                if (failure || !redirectUrl) {
                    reject(new Error(
                        failure?.message ?? 'The authorization window closed without a result'));
                    return;
                }
                resolve(redirectUrl);
            });
        })).pipe(inSubscribersZone(this.zone));
    }
}
