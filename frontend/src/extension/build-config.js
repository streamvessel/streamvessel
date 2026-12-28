// The service worker's build parameters. background.js is not part of the Angular bundle, so it
// cannot read src/environments/: a build that needs other values rewrites this file in its
// output, as scripts/fill-build-values.mjs does.

/** The page Chrome opens when the extension is removed (uninstall-url.js). Off here; a build turns
 * it on with the `url` of its owner's page. */
export const UNINSTALL_FEEDBACK = {
    enabled: false,
    url: ''
};
