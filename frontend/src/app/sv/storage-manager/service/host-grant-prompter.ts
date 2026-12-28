/**
 * Asks the user to grant host access for a connection.
 *
 * Implementations must obtain the grant from a UI affordance the user clicks —
 * `chrome.permissions.request()` needs a user gesture, and by the time
 * `prompt()` runs the gesture that started `HostAccessService.ensureFor` is
 * gone: `ensureFor` awaits `hostPermissions.contains(...)` first. The Allow
 * click inside the priming dialog is the gesture that backs the request (see
 * `HostAccessPromptComponent.allow`), which is why a dialog exists at all —
 * calling `hostPermissions.request(...)` straight from `prompt()` would both
 * skip the priming UX and fire without a gesture.
 *
 * The concrete is named for its mechanism (`Dialog...`), not a build target
 * like the `runtime/` seams: unlike those, there is only ever one
 * implementation here.
 */
export abstract class HostGrantPrompter {
    abstract prompt(host: string, origins: string[], reason?: string): Promise<boolean>;
}
