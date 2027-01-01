import { AiService } from './api/assistant-api.types';

/**
 * An AI service as the cards and settings name it: its name and who runs it, "Work (Claude) · Anthropic".
 * `runBy` comes from the server; `fallback` stands in for a server that does not send it yet.
 */
export function aiServiceLabel(service: Pick<AiService, 'name' | 'runBy'>, fallback: string): string {
    const runBy = service.runBy || fallback;
    return !service.name || service.name === runBy ? runBy : `${service.name} · ${runBy}`;
}
