import { RuntimeInfo } from './runtime/runtime-info';
import { onDefaultServer } from './backend-url';

/** The community extension's pinned id; `scripts/community-extension.mjs` stamps the key behind it. */
export const COMMUNITY_EXTENSION_ID = 'cldimmgoidilpjpkkmkjoenklibecojf';

/**
 * Whether Google and GitHub sign-in can work here. In the extension both end on a callback the
 * server accepts only for the ids it allowlists: the build's own server lists the store extension,
 * and nothing lists the community one. The desktop app's callback needs no allowlisting, but only
 * the build's own server is known to have the two set up. Email sign-in needs none of this.
 */
export function providerSignInAvailable(runtime: RuntimeInfo): boolean {
    return onDefaultServer()
        && runtime.getClientId() !== COMMUNITY_EXTENSION_ID;
}
