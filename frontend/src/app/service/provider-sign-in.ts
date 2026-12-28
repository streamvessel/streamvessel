import { RuntimeInfo } from './runtime/runtime-info';
import { onDefaultServer } from './backend-url';
import { desktopApp } from './target';

/** The community extension's pinned id; `scripts/community-extension.mjs` stamps the key behind it. */
export const COMMUNITY_EXTENSION_ID = 'cldimmgoidilpjpkkmkjoenklibecojf';

/**
 * Whether Google and GitHub sign-in can work here. Both end on a callback the server accepts
 * only for the extension ids it allowlists: the build's own server lists the store extension,
 * and nothing lists the community one. Desktop has no WebAuthFlow yet. Email sign-in needs none
 * of this.
 */
export function providerSignInAvailable(runtime: RuntimeInfo): boolean {
    return !desktopApp()
        && onDefaultServer()
        && runtime.getClientId() !== COMMUNITY_EXTENSION_ID;
}
