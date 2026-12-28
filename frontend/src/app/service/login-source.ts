/**
 * Where a `login` attempt started. `forced` is the app sending someone there (a 401, a
 * guarded route, an invalidated token) rather than a choice, and must not be counted as a
 * prompt that converted. `direct` is nowhere attributable — a typed URL, a bookmark, or a
 * magic link followed on a browser this device never saved the source to. Required on every
 * call so a new prompt cannot go unmeasured by omission.
 *
 * Lives here rather than in `analytics.service.ts`: `AuthService.login()` requires this
 * type on every call site, and login is the concept that owns it — analytics only
 * consumes it to parameterize an event. One value per distinct place in the UI where
 * someone chooses to sign in; add a new one whenever a call site isn't already one of
 * the ones below (e.g. `connection_kind_chooser` names the "sign in" answer inside the
 * Add connection picker; distinct from the connections list's own banner and
 * account panel even though all three lead to the same `AuthService.login()`).
 */
export type LoginSource =
    | 'welcome'
    | 'activation_banner'
    | 'connections_banner'
    | 'account_panel'
    | 'mcp'
    | 'log_agents'
    | 'sharing'
    | 'device_share'
    // A public link's page: its locked actions and the hosted build's invites.
    | 'public_link'
    | 'public_link_invite'
    | 'menu'
    // Named for the dialog the picker replaced; renaming it would break the GA series.
    | 'connection_kind_chooser'
    | 'forced'
    | 'direct';

/**
 * The sign-in prompts that report their own impressions and clicks, besides the login they
 * led to. `activation_banner` is the one that asks unprompted, once the extension has listed
 * a bucket, so it is also the only one that can be refused rather than ignored.
 */
export type SignInPromptSource =
    'activation_banner' | 'connections_banner' | 'mcp' | 'sharing' | 'device_share' | 'menu' | 'public_link' | 'public_link_invite';
