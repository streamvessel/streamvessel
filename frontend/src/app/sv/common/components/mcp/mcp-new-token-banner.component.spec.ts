import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ClipboardService } from '../../../../service/clipboard.service';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { McpNewTokenBannerComponent } from './mcp-new-token-banner.component';
import { spyObj } from '../../../../../testing/spy-obj';

describe('McpNewTokenBannerComponent', () => {

    let fixture: ComponentFixture<McpNewTokenBannerComponent>;
    let component: McpNewTokenBannerComponent;
    let clipboard: MockedObject<ClipboardService>;

    beforeEach(async () => {
        clipboard = spyObj<ClipboardService>('ClipboardService', ['copy', 'tryCopy']);
        clipboard.copy.mockResolvedValue();
        clipboard.tryCopy.mockResolvedValue(true);

        await TestBed.configureTestingModule({
            imports: [McpNewTokenBannerComponent],
            providers: [
                { provide: ClipboardService, useValue: clipboard },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() }
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(McpNewTokenBannerComponent);
        component = fixture.componentInstance;
        component.token = 'svmcp_secret123';
        fixture.detectChanges();
    });

    // The server picks the date when the request leaves it out, so this is where it is told.
    it('says when the token stops working', () => {
        fixture.componentRef.setInput('expiresAt', '2026-12-23T10:00:00Z');
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-new-token-expiry"]').textContent)
            .toContain('Dec 23, 2026');
    });

    it('says nothing about expiry when the backend did not report it', () => {
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-new-token-expiry"]')).toBeNull();
    });

    it('takes the plaintext from its input', () => {
        expect(component.token).toBe('svmcp_secret123');
    });

    it('renders the secret exactly once, so the user can copy it', () => {
        const el = fixture.nativeElement.querySelector('[data-testid="mcp-revealed-token"]');
        expect(el.textContent).toContain('svmcp_secret123');
    });

    it('warns that the token will not be shown again', () => {
        const warning = fixture.nativeElement.querySelector('[data-testid="mcp-reveal-warning"]');
        expect(warning.textContent.toLowerCase()).toContain('never shown again');
    });

    // Inserted inline rather than as a dialog, so nothing else announces the secret.
    it('announces itself to assistive tech when it appears', () => {
        expect(fixture.nativeElement.querySelector('.mcp-new-token').getAttribute('role')).toBe('status');
    });

    it('passes the live token down to the connect kit', () => {
        const snippet = fixture.nativeElement.querySelector('[data-testid="mcp-snippet-claude-code"]');
        expect(snippet.textContent).toContain('svmcp_secret123');
    });

    it('copies the plaintext through the clipboard service', async () => {
        await component.copyToken();
        expect(clipboard.tryCopy).toHaveBeenCalledWith('svmcp_secret123', 'Token copied');
    });

    it('puts focus on Copy when it appears, without scrolling the page', () => {
        expect(document.activeElement).toBe(fixture.nativeElement.querySelector('[data-testid="mcp-copy-token"]'));
    });

    it('lets the token go at once after it was copied', async () => {
        let dismissed = 0;
        component.dismiss.subscribe(() => dismissed++);
        await component.copyToken();

        click('mcp-dismiss-token');

        expect(dismissed).toBe(1);
        expect(query('mcp-dismiss-confirm')).toBeNull();
    });

    it('counts a copied snippet that holds the token as copied', async () => {
        let dismissed = 0;
        component.dismiss.subscribe(() => dismissed++);
        await (fixture.debugElement.query(sel => sel.name === 'app-mcp-connect-kit').componentInstance
            .copy('claude mcp add … svmcp_secret123'));

        click('mcp-dismiss-token');

        expect(dismissed).toBe(1);
    });

    it('asks before dismissing a token nobody copied, and Keep it keeps it', () => {
        let dismissed = 0;
        component.dismiss.subscribe(() => dismissed++);

        click('mcp-dismiss-token');
        expect(dismissed).toBe(0);
        expect(query('mcp-dismiss-confirm').textContent).toContain("You haven't copied this token");

        click('mcp-dismiss-keep');
        expect(query('mcp-dismiss-confirm')).toBeNull();
        expect(dismissed).toBe(0);
    });

    it('dismisses anyway when the user insists', () => {
        let dismissed = 0;
        component.dismiss.subscribe(() => dismissed++);

        click('mcp-dismiss-token');
        click('mcp-dismiss-anyway');

        expect(dismissed).toBe(1);
    });

    it('takes the warning down once the token is copied after it', async () => {
        click('mcp-dismiss-token');
        expect(query('mcp-dismiss-confirm')).not.toBeNull();

        await component.copyToken();
        fixture.detectChanges();

        expect(query('mcp-dismiss-confirm')).toBeNull();
    });

    it('does not count a copy the browser refused', async () => {
        clipboard.tryCopy.mockResolvedValue(false);
        await component.copyToken();

        click('mcp-dismiss-token');

        expect(query('mcp-dismiss-confirm')).not.toBeNull();
    });

    function query(testid: string): HTMLElement | null {
        return fixture.nativeElement.querySelector(`[data-testid="${testid}"]`);
    }

    function click(testid: string): void {
        query(testid)!.click();
        fixture.detectChanges();
    }
});
