import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { RouterLink } from '@angular/router';
import { McpToken } from '../common/service/dto/McpToken';
import { plural } from '../storage-manager/common/plural';

/** MCP access: a token's automation permission and how many automations it set up. */
@Component({
    selector: 'app-token-automations',
    imports: [RouterLink],
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        @if (token.automations && token.automations !== 'NONE') {
            <small class="block text-500 mt-1 white-space-nowrap" data-testid="mcp-token-automations">
                {{ token.automations === 'MANAGE' ? 'Manage automations' : 'See automations' }}
                @if (count) {
                    <span class="block">Set up {{ plural(count, 'automation') }} ·
                        <a routerLink="/automations">See {{ count === 1 ? 'it' : 'them' }} on Automations</a></span>
                }
            </small>
        }`
})
export class TokenAutomationsComponent {
    @Input({ required: true }) token!: McpToken;
    @Input() count = 0;
    readonly plural = plural;
}
