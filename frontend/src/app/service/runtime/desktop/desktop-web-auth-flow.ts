import { Injectable, NgZone } from '@angular/core';
import { defer, Observable } from 'rxjs';
import { SignInCancelled, WebAuthFlow } from '../web-auth-flow';
import { inSubscribersZone } from '../../../utils/zone';
import type {} from './electron-api';

/**
 * Signs in to the account in the system browser, whose result comes back to a listener the main
 * process holds (`electron/main/ipc/sign-in.ts`). Only the server's own sign-in: Google Drive, Zoom
 * and Webex each want a redirect address registered with them, which this has none of.
 */
@Injectable()
export class DesktopWebAuthFlow extends WebAuthFlow {
    override readonly cancellable = true;

    constructor(private zone: NgZone) {
        super();
    }

    getRedirectUri(): string {
        throw new Error('WebAuthFlow.getRedirectUri is not available in the desktop runtime target');
    }

    override prepareRedirectUri(): Promise<string> {
        return window.electronAPI!.signIn.listen();
    }

    launch(authUrl: string, _interactive: boolean): Observable<string> {
        return defer(async () => {
            const redirectUrl = await window.electronAPI!.signIn.open(authUrl);
            if (redirectUrl === null) {
                throw new SignInCancelled();
            }
            return redirectUrl;
        }).pipe(inSubscribersZone(this.zone));
    }

    override cancel(): void {
        window.electronAPI!.signIn.cancel();
    }
}
