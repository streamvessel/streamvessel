/** How an app reaches the MCP server. Only `oauth` apps sign in; every other one carries a token. */
export type McpConnectMethod = 'oauth' | 'link' | 'cli' | 'file' | 'other';

export type McpClientId =
    'chatgpt' | 'claude-ai' | 'claude-desktop' | 'cursor' | 'vscode' | 'claude-code' | 'codex' | 'gemini'
    | 'qwen-code' | 'windsurf' | 'opencode' | 'mcp-json' | 'other';

export interface McpClient {
    id: McpClientId;
    name: string;
    /** Two letters standing in for the app's logo, which would need a trademark check per vendor. */
    monogram: string;
    color: string;
    method: McpConnectMethod;
    /** Matched by the picker's search, so "deepseek" or "zed" finds the right entry. */
    keywords: string;
    /** A token app that can also sign in through OAuth from its own terminal; the kit offers that first. */
    signsIn?: boolean;
}

export interface McpConnectMethodInfo {
    label: string;
    /** Shown beside the chosen app, in the picker and on the badge. */
    caption: string;
    icon: string;
}

export const MCP_CONNECT_METHODS: Record<McpConnectMethod, McpConnectMethodInfo> = {
    oauth: { label: 'Sign in · no key needed', caption: 'Signs in', icon: 'pi pi-user' },
    link: { label: 'One click', caption: 'One click', icon: 'pi pi-bolt' },
    cli: { label: 'Terminal command', caption: 'Terminal command', icon: 'pi pi-code' },
    file: { label: 'Config file', caption: 'Config file', icon: 'pi pi-file' },
    other: { label: 'Anything else', caption: 'URL + header', icon: 'pi pi-ellipsis-h' }
};

export const MCP_CLIENTS: readonly McpClient[] = [
    { id: 'chatgpt', name: 'ChatGPT', monogram: 'GP', color: '#10a37f', method: 'oauth', keywords: 'openai gpt' },
    { id: 'claude-ai', name: 'Claude.ai', monogram: 'Cl', color: '#d97757', method: 'oauth', keywords: 'anthropic web' },
    { id: 'claude-desktop', name: 'Claude desktop', monogram: 'Cd', color: '#d97757', method: 'oauth', keywords: 'anthropic app' },
    { id: 'cursor', name: 'Cursor', monogram: 'Cu', color: '#111827', method: 'link', keywords: 'editor ide' },
    { id: 'vscode', name: 'VS Code', monogram: 'VS', color: '#0078d4', method: 'link', keywords: 'visual studio code copilot editor ide' },
    { id: 'claude-code', name: 'Claude Code', monogram: 'CC', color: '#c2410c', method: 'cli', keywords: 'anthropic cli' },
    { id: 'codex', name: 'Codex', monogram: 'Cx', color: '#374151', method: 'cli', keywords: 'openai cli' },
    { id: 'gemini', name: 'Gemini CLI', monogram: 'Ge', color: '#4285f4', method: 'cli', keywords: 'google' },
    { id: 'qwen-code', name: 'Qwen Code', monogram: 'Qw', color: '#615ced', method: 'cli', keywords: 'qwen alibaba coder', signsIn: true },
    { id: 'windsurf', name: 'Windsurf', monogram: 'Ws', color: '#0d9488', method: 'file', keywords: 'codeium cascade editor ide' },
    { id: 'opencode', name: 'OpenCode', monogram: 'OC', color: '#7c3aed', method: 'file', keywords: 'sst' },
    { id: 'mcp-json', name: '.mcp.json', monogram: '{ }', color: '#64748b', method: 'file', keywords: 'project file json shared team repo' },
    {
        id: 'other', name: 'Other apps', monogram: '···', color: '#94a3b8', method: 'other',
        keywords: 'lm studio cline cherry studio zed goose deepseek qwen local model ollama any generic'
    }
];

export const DEFAULT_MCP_CLIENT: McpClientId = 'claude-code';

export function mcpClient(id: string): McpClient | undefined {
    return MCP_CLIENTS.find(client => client.id === id);
}

export interface McpClientGroup {
    method: McpConnectMethod;
    label: string;
    icon: string;
    items: McpClient[];
}

/** The picker's groups, sign-in first, so "no key needed" is the first thing the open list says. */
export function mcpClientGroups(): McpClientGroup[] {
    return (Object.keys(MCP_CONNECT_METHODS) as McpConnectMethod[]).map(method => ({
        method,
        label: MCP_CONNECT_METHODS[method].label,
        icon: MCP_CONNECT_METHODS[method].icon,
        items: MCP_CLIENTS.filter(client => client.method === method)
    }));
}
