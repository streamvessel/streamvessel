import { Component, EventEmitter, Input, OnInit, Output, ChangeDetectionStrategy } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PrimeTemplate } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { SelectModule } from 'primeng/select';
import { ClipboardService } from '../../../../service/clipboard.service';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import {
    authorizationHeader, claudeCodeCommand, codexCommand, cursorDeepLink, geminiCliCommand, mcpJsonConfig,
    mcpServerUrl, openCodeConfig, qwenCodeCommand, qwenCodeSignInCommand, TOKEN_PLACEHOLDER, tokenEnvExport, vsCodeDeepLink, windsurfConfig
} from '../../service/mcp/mcp-client-config';
import {
    DEFAULT_MCP_CLIENT, MCP_CONNECT_METHODS, McpClient, McpClientGroup, McpClientId, McpConnectMethodInfo,
    mcpClient, mcpClientGroups
} from '../../service/mcp/mcp-clients';

/** Where the last app picked and the few before it are kept, so a returning user skips the list. */
export const MCP_CONNECT_APP_KEY = 'mcp_connect_app';
const RECENT_LIMIT = 3;

interface RememberedApps {
    app: McpClientId;
    recent: McpClientId[];
}

/** A run of snippet text, marked where it is the token or the placeholder standing in for it. */
interface SnippetPart {
    text: string;
    mark: 'token' | 'placeholder' | null;
}

@Component({
    selector: 'app-mcp-connect-kit',
    imports: [ButtonModule, SelectModule, FormsModule, NgTemplateOutlet, PrimeTemplate],
    templateUrl: './mcp-connect-kit.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['./mcp-connect-kit.component.scss']
})
export class McpConnectKitComponent implements OnInit {

    /** The token just created, or null where the kit shows placeholders. */
    @Input() token: string | null = null;
    /** A labelled copy button under each snippet, for the step where copying it is the one thing left. */
    @Input() emphasise = false;
    /**
     * The app already chosen elsewhere (the share dialog's picker): the kit then shows only its
     * setup, with no picker of its own, and neither reads nor remembers the last app picked.
     */
    @Input() set app(id: McpClientId | null) {
        this.fixedApp = id && mcpClient(id) ? id : null;
        if (this.fixedApp) {
            this.selectedId = this.fixedApp;
        }
    }
    fixedApp: McpClientId | null = null;
    /** Asked for from the placeholder note; the page that hosts the kit opens its create dialog. */
    @Output() createToken = new EventEmitter<void>();
    /** The token left the page: copied in a value that holds it, or sent with a one-click link.
     *  The banner then lets it go without asking. */
    @Output() tokenHandedOff = new EventEmitter<void>();

    readonly groups: McpClientGroup[] = mcpClientGroups();
    selectedId: McpClientId = DEFAULT_MCP_CLIENT;
    recent: McpClientId[] = [];
    /** Set by a pick, so a remembered app that loads after it does not undo it. */
    private picked = false;

    constructor(private clipboard: ClipboardService, private storage: KeyValueStorage) {}

    ngOnInit(): void {
        if (!this.fixedApp) {
            void this.restoreLastApp();
        }
    }

    private async restoreLastApp(): Promise<void> {
        const remembered = await this.storage.get<RememberedApps>(MCP_CONNECT_APP_KEY).catch(() => undefined);
        if (!this.picked && !this.fixedApp && remembered && mcpClient(remembered.app)) {
            this.selectedId = remembered.app;
            this.recent = (remembered.recent ?? []).filter(id => !!mcpClient(id));
        }
    }

    get selected(): McpClient { return mcpClient(this.selectedId)!; }
    get method(): McpConnectMethodInfo { return MCP_CONNECT_METHODS[this.selected.method]; }
    get recentApps(): McpClient[] {
        return this.recent.filter(id => id !== this.selectedId).map(id => mcpClient(id)!);
    }

    get serverUrl(): string { return mcpServerUrl(); }
    get authorizationHeader(): string { return authorizationHeader(this.token); }
    get tokenEnvExport(): string { return tokenEnvExport(this.token); }
    get qwenCodeSignIn(): string { return qwenCodeSignInCommand(); }
    get mcpJson(): string { return JSON.stringify(mcpJsonConfig(), null, 2); }

    /** The command or file the chosen app takes; null for the apps that need no snippet. */
    get snippet(): string | null {
        switch (this.selectedId) {
            case 'claude-code': return claudeCodeCommand(this.token);
            case 'codex': return codexCommand(this.token);
            case 'gemini': return geminiCliCommand(this.token);
            case 'qwen-code': return qwenCodeCommand(this.token);
            case 'windsurf': return JSON.stringify(windsurfConfig(this.token), null, 2);
            case 'opencode': return JSON.stringify(openCodeConfig(this.token), null, 2);
            default: return null;
        }
    }

    get deepLink(): string | null {
        if (!this.token) {
            return null;
        }
        if (this.selectedId === 'cursor') {
            return cursorDeepLink(this.token);
        }
        return this.selectedId === 'vscode' ? vsCodeDeepLink(this.token) : null;
    }

    /** The snippet split so the template can mark the token, never by building HTML from it. */
    parts(text: string): SnippetPart[] {
        const needle = this.token ?? TOKEN_PLACEHOLDER;
        const mark: SnippetPart['mark'] = this.token ? 'token' : 'placeholder';
        return text.split(needle).flatMap((run, i): SnippetPart[] =>
            i === 0 ? [{ text: run, mark: null }] : [{ text: needle, mark }, { text: run, mark: null }])
            .filter(part => part.text);
    }

    pick(id: McpClientId): void {
        if (this.fixedApp || !mcpClient(id) || id === this.selectedId) {
            return;
        }
        this.picked = true;
        const previous = this.selectedId;
        this.selectedId = id;
        this.recent = [previous, ...this.recent.filter(r => r !== previous && r !== id)].slice(0, RECENT_LIMIT);
        this.storage.set(MCP_CONNECT_APP_KEY, { app: id, recent: this.recent } satisfies RememberedApps)
            .catch(() => undefined);
    }

    async copy(value: string): Promise<void> {
        const copied = await this.clipboard.tryCopy(value);
        if (copied && this.token && value.includes(this.token)) {
            this.tokenHandedOff.emit();
        }
    }
}
