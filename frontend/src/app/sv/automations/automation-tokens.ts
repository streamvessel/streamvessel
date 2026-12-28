import { plural } from '../storage-manager/common/plural';
import { isAppToken, managesAutomations, McpToken } from '../common/service/dto/McpToken';
import { heldFilePermissionOptions } from '../common/service/mcp/mcp-file-permissions';
import { tokenStatus } from '../common/service/mcp/mcp-token-status';
import { Automation } from './automation';
import { AutomationConfirmData } from './dialogs/automation-confirm.component';

/** e.g. "List files, Open files · Manage automations". */
export function canText(token: McpToken): string {
    const files = heldFilePermissionOptions(token).map(option => option.label).join(', ') || 'No file access';
    if (token.automations === 'MANAGE') return `${files} · Manage automations`;
    if (token.automations === 'VIEW') return `${files} · See automations`;
    return files;
}

/** Shown under App access: active app tokens, and agent tokens that can manage automations. */
export function listedUnderAppAccess(token: McpToken): boolean {
    return tokenStatus(token) === 'ACTIVE' && (isAppToken(token) || managesAutomations(token));
}

/** Automations a token set up; revoking the token deletes them. */
export function automationsBy(token: McpToken, automations: readonly Automation[]): Automation[] {
    return automations.filter(a => a.createdBy?.tokenId === token.id);
}

export function countByToken(automations: readonly Automation[]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const a of automations) {
        const tokenId = a.createdBy?.tokenId;
        if (tokenId) counts[tokenId] = (counts[tokenId] ?? 0) + 1;
    }
    return counts;
}

/** Revoke confirmation that lists the automations it deletes. */
export function revokeConfirmation(token: McpToken, made: readonly Automation[]): AutomationConfirmData {
    const app = isAppToken(token);
    const names = made.map(a => a.name);
    return {
        message: made.length
            ? `${token.name} loses access right away, and ${made.length === 1 ? 'the automation it set up is'
                : `the ${made.length} automations it set up are`} deleted:`
            : `${token.name} loses access right away.`,
        list: names,
        note: app ? 'Workflows that use it stop working until someone signs in to StreamVessel again from the app.' : undefined,
        acceptLabel: made.length ? `Revoke and delete ${plural(made.length, 'automation')}` : 'Revoke',
        danger: true,
    };
}
