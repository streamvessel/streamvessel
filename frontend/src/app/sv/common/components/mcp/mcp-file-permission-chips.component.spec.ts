import { TestBed } from '@angular/core/testing';
import { McpFilePermissionChipsComponent } from './mcp-file-permission-chips.component';
import { McpToken } from '../../service/dto/McpToken';

describe('McpFilePermissionChipsComponent', () => {
    function render(token: Partial<McpToken>): HTMLElement {
        const fixture = TestBed.createComponent(McpFilePermissionChipsComponent);
        fixture.componentRef.setInput('token', token as McpToken);
        fixture.detectChanges();
        return fixture.nativeElement;
    }

    it('names the access first, with the permissions as chips under it', () => {
        const host = render({ filePermissions: ['LIST', 'OPEN', 'WRITE'] });
        expect(host.querySelector('[data-testid="mcp-access-name"]')!.textContent!.trim()).toBe('Read and write');
        expect([...host.querySelectorAll('[data-testid^="mcp-file-permission-"]')].map(e => e.textContent!.trim()))
            .toEqual(['List files', 'Open files', 'Write files']);
    });

    it('adds a chip for each history permission, and keeps the access name of the four', () => {
        const host = render({ filePermissions: ['LIST', 'OPEN', 'HISTORY', 'PURGE_HISTORY'] });
        expect(host.querySelector('[data-testid="mcp-access-name"]')!.textContent!.trim()).toBe('Read only');
        expect([...host.querySelectorAll('[data-testid^="mcp-file-permission-"]')].map(e => e.textContent!.trim()))
            .toEqual(['List files', 'Open files', 'See history', 'Purge history']);
    });

    it('names nothing for a key with no file access', () => {
        const host = render({ filePermissions: [] });
        expect(host.querySelector('[data-testid="mcp-access-name"]')).toBeNull();
        expect(host.textContent).toContain('No file access');
    });
});
