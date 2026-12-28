import { leadsToAiApp } from './mcp-routes';

describe('leadsToAiApp', () => {
    it('knows the MCP page and the consent screen under it', () => {
        expect(leadsToAiApp('/mcp')).toBe(true);
        expect(leadsToAiApp('/mcp?x=1')).toBe(true);
        expect(leadsToAiApp('/mcp/connect?client_id=a')).toBe(true);
    });

    it('is not fooled by a page whose name only starts the same, or by nothing', () => {
        expect(leadsToAiApp('/mcpx')).toBe(false);
        expect(leadsToAiApp('/s3-explorer?path=/mcp')).toBe(false);
        expect(leadsToAiApp(null)).toBe(false);
    });
});
