import { RuntimeInfo } from './runtime/runtime-info';
import { providerSignInAvailable } from './provider-sign-in';
import { ServerFeatures } from './server-config/server-features.service';
import { ServerSignIn, SignInMode } from './server-config/server-config';
import { packagedApp } from './target';

export interface SignInMethods {
    google: boolean;
    github: boolean;
    email: boolean;
}

/**
 * The login page's sign-in buttons, from the server's `signIn` answer on web. A packaged app
 * (nothing read before sign-in) or an older server falls back to the default: Google and GitHub
 * only on the build's own server, email everywhere.
 */
export function signInMethods(server: ServerFeatures, runtime: RuntimeInfo): SignInMethods {
    const answer = serverSignIn(server);
    if (answer) {
        return { google: answer.google, github: answer.github, email: answer.email };
    }
    const providers = providerSignInAvailable(runtime);
    return { google: providers, github: providers, email: true };
}

/**
 * Which sign-in page this server has: Stream Vessel's own, or a provider's dedicated install's
 * (`console-session`, `none`), which `ConsoleSignInComponent` shows. A packaged app and an older
 * server keep Stream Vessel's own.
 */
export function signInMode(server: ServerFeatures): SignInMode {
    return serverSignIn(server)?.mode ?? 'stream-vessel-login';
}

/** A packaged app reads nothing before sign-in, so its sign-in never follows the server's answer. */
function serverSignIn(server: ServerFeatures): ServerSignIn | null {
    return packagedApp() ? null : server.signIn();
}
