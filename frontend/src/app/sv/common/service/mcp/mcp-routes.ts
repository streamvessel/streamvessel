/**
 * Whether a router URL is the MCP page or an AI app's consent screen under it (`mcp/connect`),
 * as `sv-routing.module.ts` declares them. The login page reads it to say what a sign-in is for.
 */
export function leadsToAiApp(url: string | null): boolean {
    return /^\/mcp(?:[/?#]|$)/.test(url ?? '');
}
