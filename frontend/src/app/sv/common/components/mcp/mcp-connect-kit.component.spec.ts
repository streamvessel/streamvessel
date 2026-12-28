import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MessageService } from 'primeng/api';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { MCP_CONNECT_APP_KEY, McpConnectKitComponent } from './mcp-connect-kit.component';
import { spyObj } from '../../../../../testing/spy-obj';

describe('McpConnectKitComponent', () => {

    let fixture: ComponentFixture<McpConnectKitComponent>;
    let component: McpConnectKitComponent;
    let storage: FakeKeyValueStorage;

    const el = (testid: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testid}"]`);

    async function render(token: string | null): Promise<void> {
        component.token = token;
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    }

    function pick(id: Parameters<McpConnectKitComponent['pick']>[0]): void {
        component.pick(id);
        fixture.detectChanges();
    }

    beforeEach(async () => {
        storage = new FakeKeyValueStorage();
        await TestBed.configureTestingModule({
            imports: [McpConnectKitComponent, NoopAnimationsModule],
            providers: [
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: KeyValueStorage, useValue: storage }
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(McpConnectKitComponent);
        component = fixture.componentInstance;
    });

    it('opens on Claude Code for a first visit, with the real token in the command', async () => {
        await render('svmcp_real');
        expect(el('mcp-snippet-claude-code')!.textContent).toContain('Bearer svmcp_real');
        expect(el('mcp-server-url')).not.toBeNull();
    });

    it('marks the token in the snippet, and the placeholder when there is none', async () => {
        await render('svmcp_real');
        expect(el('mcp-snippet-claude-code')!.querySelector('.kit-token')!.textContent).toBe('svmcp_real');

        await render(null);
        expect(el('mcp-snippet-claude-code')!.querySelector('.kit-placeholder')!.textContent).toBe('<YOUR_KEY>');
        expect(el('mcp-placeholder-note')).not.toBeNull();
    });

    it('groups the picker by how each app connects, sign-in first', () => {
        expect(component.groups.map(g => g.method)).toEqual(['oauth', 'link', 'cli', 'file', 'other']);
        expect(component.groups[0].items.map(c => c.id)).toEqual(['chatgpt', 'claude-ai', 'claude-desktop']);
    });

    it('shows the chosen app\'s instructions alone', async () => {
        await render('svmcp_real');
        pick('codex');
        expect(el('mcp-snippet-codex')!.textContent).toContain('export STREAMVESSEL_MCP_TOKEN=svmcp_real');
        expect(el('mcp-codex-note')).not.toBeNull();
        expect(el('mcp-snippet-claude-code')).toBeNull();
    });

    // A deep link built from a placeholder installs cleanly and fails on the first tool call,
    // far from the cause, so without a token the button is disabled and says why.
    it('offers the one-click link only with a token', async () => {
        await render(null);
        pick('cursor');
        expect(el('mcp-add-to-cursor')).toBeNull();
        expect(el('mcp-add-to-cursor-disabled')).not.toBeNull();
        expect(el('mcp-deeplink-needs-token')).not.toBeNull();

        await render('svmcp_real');
        expect(el('mcp-add-to-cursor')!.getAttribute('href')).toContain('cursor://anysphere.cursor-deeplink/mcp/install');
    });

    // The banner asks before letting an uncopied token go; one sent with the link was handed off.
    it('counts the one-click link as handing the token off', async () => {
        await render('svmcp_real');
        pick('cursor');
        let handedOff = 0;
        component.tokenHandedOff.subscribe(() => handedOff++);
        const link = el('mcp-add-to-cursor')!;
        link.addEventListener('click', event => event.preventDefault());

        link.click();

        expect(handedOff).toBe(1);
    });

    it('tells a sign-in app that no key is needed, and shows no snippet', async () => {
        await render('svmcp_real');
        pick('chatgpt');
        expect(el('mcp-oauth-callout')!.textContent).toContain('You don\'t need a key');
        expect(el('mcp-oauth-url')!.textContent).toContain('/mcp');
        expect(fixture.nativeElement.textContent).not.toContain('svmcp_real');
        expect(el('mcp-signin-hint')).toBeNull();
    });

    it('points token users at sign-in from the hint', async () => {
        await render(null);
        el('mcp-signin-hint')!.querySelector('button')!.click();
        fixture.detectChanges();
        expect(component.selectedId).toBe('chatgpt');
    });

    // The file is meant to be committed, so it names the variable even right after a token is created.
    it('keeps the token out of .mcp.json and puts it in the export line', async () => {
        await render('svmcp_real');
        pick('mcp-json');
        expect(el('mcp-snippet-mcp-json')!.textContent).toContain('${STREAMVESSEL_MCP_TOKEN}');
        expect(el('mcp-snippet-mcp-json')!.textContent).not.toContain('svmcp_real');
        expect(el('mcp-snippet-mcp-json-env')!.textContent).toContain('svmcp_real');
        expect(el('mcp-json-commit-note')!.textContent).toContain('Safe to commit');
    });

    it('offers qwen code sign-in first, with a command that carries no token', async () => {
        await render('svmcp_real');
        pick('qwen-code');
        expect(el('mcp-cli-signin-callout')!.textContent).toContain("You don't need a key");
        const signIn = el('mcp-snippet-qwen-code-signin')!.textContent!;
        expect(signIn).toContain('qwen mcp add --scope user --transport http streamvessel');
        expect(signIn).not.toContain('svmcp_real');
        expect(signIn).not.toContain('--header');
        expect(el('mcp-cli-signin-steps')!.textContent).toContain('Authenticate');
        expect(el('mcp-token-badge')).toBeNull();
        expect(el('mcp-cli-token-heading')!.textContent).toContain('Or use a token');
    });

    it('shows no sign-in steps for a terminal app that cannot sign in', async () => {
        await render(null);
        pick('codex');
        expect(el('mcp-cli-signin-callout')).toBeNull();
        expect(el('mcp-token-badge')).not.toBeNull();
    });

    it('gives qwen code its terminal command, with the token filled in', async () => {
        await render('svmcp_real');
        pick('qwen-code');
        expect(el('mcp-snippet-qwen-code')!.textContent).toContain('qwen mcp add --scope user --transport http streamvessel');
        expect(el('mcp-snippet-qwen-code')!.querySelector('.kit-token')!.textContent).toBe('svmcp_real');
        expect(el('mcp-qwen-code-note')!.textContent).toContain('~/.qwen/settings.json');
    });

    it('gives other apps the url and the header, and names DeepSeek', async () => {
        await render('svmcp_real');
        pick('other');
        expect(el('mcp-server-url')).not.toBeNull();
        expect(el('mcp-other-header')!.textContent).toBe('Authorization: Bearer svmcp_real');
        expect(el('mcp-other-note')!.textContent).toContain('DeepSeek');
    });

    it('remembers the app picked and offers the previous ones as recent', async () => {
        await render(null);
        pick('codex');
        pick('cursor');
        await fixture.whenStable();

        expect(storage.store.get(MCP_CONNECT_APP_KEY)).toEqual({ app: 'cursor', recent: ['codex', 'claude-code'] });
        expect(el('mcp-recent-codex')).not.toBeNull();
        expect(el('mcp-recent-cursor')).toBeNull();
    });

    it('does not count the app already shown as a recent one when it is picked again', async () => {
        await render(null);
        pick('codex');
        pick('codex');
        await fixture.whenStable();

        expect(storage.store.get(MCP_CONNECT_APP_KEY)).toEqual({ app: 'codex', recent: ['claude-code'] });
    });

    it('opens on the app remembered from last time', async () => {
        storage.store.set(MCP_CONNECT_APP_KEY, { app: 'gemini', recent: ['codex'] });
        await render('svmcp_real');
        expect(el('mcp-snippet-gemini')).not.toBeNull();
        expect(el('mcp-recent-codex')).not.toBeNull();
    });

    it('asks the page for a token from the placeholder note', async () => {
        let asked = 0;
        component.createToken.subscribe(() => asked++);
        await render(null);
        el('mcp-placeholder-note')!.querySelector('button')!.click();
        expect(asked).toBe(1);
    });

    it('toasts when the clipboard is blocked', async () => {
        vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
        const messages = TestBed.inject(MessageService) as MockedObject<MessageService>;

        await component.copy('anything');

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'error',
            detail: 'Your browser blocked the clipboard. Try copying manually.'
        }));
    });

    it('shows only the setup of an app chosen elsewhere, and leaves the remembered app alone', async () => {
        storage.store.set(MCP_CONNECT_APP_KEY, { app: 'cursor', recent: [] });
        component.app = 'codex';
        await render('svmcp_real');
        expect(el('mcp-client-picker')).toBeNull();
        expect(el('mcp-snippet-codex')!.textContent).toContain('svmcp_real');
        component.pick('gemini');
        expect(component.selectedId).toBe('codex');
        expect(storage.store.get(MCP_CONNECT_APP_KEY)).toEqual({ app: 'cursor', recent: [] });
    });
});
