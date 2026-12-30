import { Message } from '@ag-ui/core';
import { ALLOW, NO_ANSWER } from '../confirm-change/confirm-change';

/** `in-progress` while the arguments stream, `executing` until the result, then `complete`. */
export type ToolCallStatus = 'in-progress' | 'executing' | 'complete';

/** The one tool the panel answers: a card asking the user before a change. */
export const CONFIRM_CHANGE = 'confirm_change';

/**
 * A card's answer: the id of the choice the user made, or the server's `NO_ANSWER` for a card the user
 * moved on from.
 */
export type CardChoiceId = string;

/**
 * A write that did not run, and why in the user's words: they declined its card or moved on from it,
 * the server refused it ("Refused: "), or it had nothing to change ("Nothing to do: ").
 */
export interface NotRun {
    kind: 'DENY' | 'NO_ANSWER' | 'REFUSED' | 'NOTHING';
    why: string;
}

export interface ChatToolCall {
    id: string;
    name: string;
    /** Empty until the arguments parse. */
    args: Record<string, unknown>;
    status: ToolCallStatus;
    /** The tool message's content, once it has one. */
    result?: string;
    /** On a card, once answered. */
    choice?: CardChoiceId;
    /** On a write that did not run. */
    notRun?: NotRun;
    /** On a card the user allowed: its write then did not run all the same. */
    writeNotRun?: NotRun;
}

export type ChatRow =
    | { kind: 'user'; id: string; text: string; pending: boolean }
    | { kind: 'assistant'; id: string; text: string; streaming: boolean }
    | { kind: 'reasoning'; id: string; text: string; streaming: boolean }
    | { kind: 'tool'; id: string; call: ChatToolCall }
    | { kind: 'stopped'; id: string };

function textOf(content: unknown): string {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map(part => (part as { type?: string; text?: string }).type === 'text' ? (part as { text: string }).text : '').join('');
    }
    return '';
}

function parsedArgs(text: string | undefined): Record<string, unknown> {
    try {
        const value: unknown = JSON.parse(text || '{}');
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
    } catch {
        return {};
    }
}

const REFUSED = 'Refused: ';
const NOTHING_TO_DO = 'Nothing to do: ';

/**
 * The server's result for a write that did not run, as the user reads it: the first line after its marker,
 * or "Nothing was changed." where the server gave none.
 * Read the marker, never the wording; anything after a line break is for the model alone.
 */
export function notRunResult(result: unknown): NotRun | null {
    if (typeof result !== 'string') return null;
    const marker = result.startsWith(REFUSED) ? REFUSED : result.startsWith(NOTHING_TO_DO) ? NOTHING_TO_DO : null;
    if (!marker) return null;
    // Never re-cased: a reason can start with a key, and keys are case-sensitive.
    const why = result.slice(marker.length).split('\n')[0].trim() || 'Nothing was changed.';
    return { kind: marker === REFUSED ? 'REFUSED' : 'NOTHING', why };
}

/** The answer's choice; an answer from before `choice` names the old `decision`. */
export function choiceOf(result: string | undefined): CardChoiceId | undefined {
    try {
        const answer = JSON.parse(result ?? '') as { choice?: unknown; decision?: unknown };
        const choice = answer.choice ?? answer.decision;
        return typeof choice === 'string' ? choice : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Calls already drawn, by id, with the text they were built from. While an answer streams, the rows
 * are worked out again four times a second: a call whose arguments and result have not changed keeps
 * its object, so nothing is parsed again and no row or card below it redraws.
 */
export type ToolCallCache = Map<string, { argsText: string; call: ChatToolCall }>;

function sameCall(a: ChatToolCall, b: ChatToolCall): boolean {
    return a.status === b.status && a.result === b.result && a.choice === b.choice
        && a.notRun?.kind === b.notRun?.kind && a.notRun?.why === b.notRun?.why
        && a.writeNotRun?.kind === b.writeNotRun?.kind && a.writeNotRun?.why === b.writeNotRun?.why;
}

/**
 * The transcript, from the agent's messages: a tool's result is shown on its call's row, never as a
 * row of its own. Messages queued while a run goes follow as pending, until the run takes them.
 *
 * The server keeps a write while its card waits and sends it, run or refused, once the card is settled. The
 * card names its write (`toolCallId`), so a refused write says whether the user declined it or moved
 * on, and a card the user allowed says when its write was refused all the same.
 */
export function chatRows(messages: Message[], pending: { id: string; text: string }[], ended: ReadonlySet<string>,
                         running: boolean, stopped: boolean, cache: ToolCallCache = new Map()): ChatRow[] {
    const results = new Map<string, string>();
    for (const message of messages) {
        if (message.role === 'tool') results.set(message.toolCallId, textOf(message.content));
    }
    const argsFor = (id: string, text: string) => {
        const kept = cache.get(id);
        return kept && kept.argsText === text ? kept.call.args : parsedArgs(text);
    };
    // Each card's write, and the choice made on it.
    const cardOf = new Map<string, { id: string; choice?: CardChoiceId }>();
    for (const message of messages) {
        if (message.role !== 'assistant') continue;
        for (const call of message.toolCalls ?? []) {
            if (call.function.name !== CONFIRM_CHANGE) continue;
            const write = argsFor(call.id, call.function.arguments ?? '')['toolCallId'];
            if (typeof write === 'string') cardOf.set(write, { id: call.id, choice: choiceOf(results.get(call.id)) });
        }
    }
    const writeOutcome = new Map<string, NotRun>();
    for (const [write, card] of cardOf) {
        const notRun = notRunResult(results.get(write));
        if (notRun && card.choice === ALLOW) writeOutcome.set(card.id, notRun);
    }

    const last = messages[messages.length - 1];
    const rows: ChatRow[] = [];
    const seen = new Set<string>();
    for (const message of messages) {
        const streaming = running && message === last;
        if (message.role === 'user') {
            rows.push({ kind: 'user', id: message.id, text: textOf(message.content), pending: false });
        } else if (message.role === 'assistant') {
            const text = textOf(message.content);
            if (text) rows.push({ kind: 'assistant', id: message.id, text, streaming });
            for (const call of message.toolCalls ?? []) {
                const result = results.get(call.id);
                const status: ToolCallStatus = result !== undefined ? 'complete'
                    : ended.has(call.id) || !running ? 'executing' : 'in-progress';
                const isCard = call.function.name === CONFIRM_CHANGE;
                const cardChoice = cardOf.get(call.id)?.choice;
                const built: ChatToolCall = {
                    id: call.id, name: call.function.name, args: {}, status, result,
                    ...(isCard ? { choice: choiceOf(result), writeNotRun: writeOutcome.get(call.id) } : { notRun: notRunOf(result, cardChoice) }),
                };
                const argsText = call.function.arguments ?? '';
                const kept = cache.get(call.id);
                let drawn: ChatToolCall;
                if (kept && kept.argsText === argsText && sameCall(kept.call, built)) {
                    drawn = kept.call;
                } else {
                    drawn = { ...built, args: argsFor(call.id, argsText) };
                    cache.set(call.id, { argsText, call: drawn });
                }
                seen.add(call.id);
                rows.push({ kind: 'tool', id: call.id, call: drawn });
            }
        } else if (message.role === 'reasoning') {
            rows.push({ kind: 'reasoning', id: message.id, text: textOf(message.content), streaming });
        }
    }
    for (const id of [...cache.keys()]) {
        if (!seen.has(id)) cache.delete(id);
    }
    for (const item of pending) {
        rows.push({ kind: 'user', id: item.id, text: item.text, pending: true });
    }
    if (stopped) rows.push({ kind: 'stopped', id: 'stopped' });
    return rows;
}

/** A write that did not run: its card's answer when the user declined or moved on, else the server's own words. */
function notRunOf(result: string | undefined, cardChoice: CardChoiceId | undefined): NotRun | undefined {
    const notRun = notRunResult(result);
    if (!notRun) return undefined;
    if (cardChoice === NO_ANSWER) return { kind: 'NO_ANSWER', why: 'You sent another message instead.' };
    if (cardChoice !== undefined && cardChoice !== ALLOW) return { kind: 'DENY', why: 'You declined.' };
    return notRun;
}
