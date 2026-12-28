import { inject, Injectable } from '@angular/core';
import { Observable, of } from 'rxjs';
import { AuthService } from './auth.service';
import { ServerFeatures } from './server-config/server-features.service';
import { signInMode } from './sign-in-methods';

/**
 * Whether a signed-in page may open on a storage provider's dedicated install, where the user of
 * this session must be the one signed in to the provider's console. This default cannot ask the
 * console, so on such an install (`console-session`) it lets nobody in: it signs out and stops on
 * the login page, which says this build has no provider sign-in. Every other install has nothing
 * to ask. `EeModule` binds the real check, which `implements` these two methods, so one it misses
 * is a build error.
 */
@Injectable({ providedIn: 'root' })
export class ConsoleWatcher {

    private readonly server = inject(ServerFeatures);
    private readonly auth = inject(AuthService);

    /** Whether a signed-in page may open without asking. */
    settled(): boolean {
        return signInMode(this.server) !== 'console-session';
    }

    /** For the signed-in guard: true when the page at `url` may open; false after signing out. */
    confirm(url: string): Observable<boolean> {
        if (this.settled()) {
            return of(true);
        }
        // Signed out, not only turned away: the login page sends a signed-in user straight back here.
        this.auth.signOutForConsole(url, true);
        return of(false);
    }
}
