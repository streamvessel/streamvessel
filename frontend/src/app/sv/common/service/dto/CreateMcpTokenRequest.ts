import { FilePermission, McpAutomationPermission, McpTokenPurpose, McpTokenScope } from './McpToken';

export interface CreateMcpTokenRequest {
    name: string;
    /** At least one. Replaces the old `scope` tier, which the server still accepts from older clients. */
    filePermissions: FilePermission[];
    /** UTC ISO-8601, strictly in the future (@Future) and at most a year out. There is no "never":
     *  The server gives an omitted expiry 90 days, so the dialog always says which date it wants. */
    expiresAt: string;
    /** Where the token may operate. Absent or empty mints a whole-account token. */
    scopes?: McpTokenScope[];
    /** Absent means NONE. */
    automations?: McpAutomationPermission;
    /** Absent means AGENT. */
    purpose?: McpTokenPurpose;
}
