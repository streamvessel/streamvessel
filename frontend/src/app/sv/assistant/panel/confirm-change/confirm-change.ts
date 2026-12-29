import { z } from 'zod';
import { PlaceLink } from '../places/place';

/**
 * `confirm_change`'s arguments: one general card (`backend/docs/openapi/assistant.json`,
 * `ConfirmChangeArgs`). The server writes every word and every choice; the card only shows them, so a
 * new kind of question needs no change here. A name the user or the model chose comes only as a
 * part's `value`, which is shown as plain text.
 */

const CARD_PLACE = z.object({ connectionId: z.string(), bucket: z.string(), path: z.string() });

/** How a part is shown; absent, or a weight this build does not know, is normal. */
const CARD_WEIGHT = z.enum(['STRONG', 'MUTED']).nullish().catch(null);

/** One part of a line: words the server wrote, or a value (a bucket, a key, an owner), linked when it names a place. */
const CARD_TEXT = z.union([
    z.object({ value: z.string(), place: CARD_PLACE.nullish(), weight: CARD_WEIGHT }),
    z.object({ text: z.string(), weight: CARD_WEIGHT }),
]);

/** Parts an older server does not send, or sends unreadable, are absent: the plain line is shown. */
const ANSWERED_PARTS = z.array(CARD_TEXT).min(1).nullish().catch(null);

const CARD_CHOICE = z.object({
    id: z.string(),
    label: z.string(),
    /** A style this build does not know draws as PLAIN. */
    style: z.enum(['PRIMARY', 'DANGER', 'PLAIN']).catch('PLAIN'),
    answered: z.string(),
    /** The same line in parts, names as values. */
    answeredParts: ANSWERED_PARTS,
});

const OFFER_PLACE = { connectionId: z.string(), bucket: z.string() };
const CARD_OFFER = z.union([
    /** answered: the Allow line once versioning is on, without the bucket the versioning line names. */
    z.object({ type: z.literal('TURN_ON_VERSIONING'), ...OFFER_PLACE, answered: ANSWERED_PARTS }),
    z.object({ type: z.literal('ASK_OWNER'), ...OFFER_PLACE, owner: z.string().nullish() }),
]);

export const CONFIRM_CHANGE_ARGS = z.object({
    confirmationId: z.string(),
    /** The call it asks about, whose events come once the card is answered. */
    toolCallId: z.string().optional(),
    /** For tests and analytics; new kinds may come. */
    kind: z.string().optional(),
    /** A tone this build does not know reads as WARN. */
    tone: z.enum(['INFO', 'WARN', 'DANGER']).catch('WARN'),
    title: z.array(CARD_TEXT).min(1),
    lines: z.array(z.array(CARD_TEXT)).nullish().transform(lines => lines ?? []),
    facts: z.array(z.object({ label: z.string(), value: z.string() })).nullish().transform(facts => facts ?? []),
    list: z.object({ items: z.array(CARD_TEXT), more: z.number().int().min(0).catch(0) }).nullish(),
    choices: z.array(CARD_CHOICE).min(1),
    /** Under the buttons: what Allow covers beyond what the card lists. */
    footnote: z.array(CARD_TEXT).nullish().catch(null).transform(footnote => footnote ?? []),
    /** On a storage class card: the class the files are in (absent when unknown or mixed) and the one they go to. */
    storageClass: z.object({ from: z.string().nullish(), to: z.string() }).nullish().catch(null),
    /** An offer this build does not know is left out. */
    offers: z.array(z.unknown()).nullish().catch([]).transform(offers => (offers ?? []).flatMap(offer => {
        const known = CARD_OFFER.safeParse(offer);
        return known.success ? [known.data] : [];
    })),
});

export type ConfirmChangeArgs = z.infer<typeof CONFIRM_CHANGE_ARGS>;
export type CardText = z.infer<typeof CARD_TEXT>;
export type CardChoice = z.infer<typeof CARD_CHOICE>;
export type CardOffer = z.infer<typeof CARD_OFFER>;
export type CardTone = ConfirmChangeArgs['tone'];
export type CardWeight = 'STRONG' | 'MUTED';

/** The answer, the tool message's content: one of the card's choices by its id. */
export interface ConfirmChangeResult {
    confirmationId: string;
    choice: string;
}

/** The choice an offer answers with once it has done its part. */
export const ALLOW = 'ALLOW';
/** The answer of a card this build cannot show. */
export const DENY = 'DENY';
/** The server's answer for a card the user moved on from. */
export const NO_ANSWER = 'NO_ANSWER';

export const UNREADABLE_CARD = 'This question can\'t be shown in this version of Stream Vessel. Reload the page to answer it.';

/** A part as the card draws it: words, or a value (cut short, with the whole of it) with its place as a link. */
export type CardPart = { text: string } | { value: string; whole: string; link: PlaceLink | null };

/** Parts to draw; with {@code cutAt}, a longer value is cut in the middle. */
export function cardParts(parts: readonly CardText[], cutAt: number | null = null): CardPart[] {
    return parts.map(part => {
        if (!('value' in part)) {
            return { text: part.text };
        }
        const whole = shownValue(part.value);
        const value = cutAt === null ? whole : middleCut(whole, cutAt);
        return { value, whole, link: part.place ? { place: { ...part.place }, label: value } : null };
    });
}

/** At most {@code max} characters: the start, an ellipsis, and the end, so a file's extension shows. */
export function middleCut(value: string, max: number): string {
    const characters = Array.from(value);
    if (characters.length <= max) return value;
    const end = Math.min(16, Math.floor((max - 1) / 3));
    return characters.slice(0, max - 1 - end).join('') + '…' + characters.slice(characters.length - end).join('');
}

// Control and text-direction characters: a right-to-left override shows "fdp.exe" as "exe.pdf".
const HIDDEN_CHARACTERS = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** A value as the card shows it: hidden characters as U+FFFD. The server does the same; this holds for an older one. */
export function shownValue(value: string): string {
    return value.replace(HIDDEN_CHARACTERS, '\uFFFD');
}

/** A line's weight: its first part's, since the server weights a line as a whole. */
export function lineWeight(line: readonly CardText[]): CardWeight | null {
    return line[0]?.weight ?? null;
}

/** Parts as one string: the card's accessible name. */
export function plainText(parts: readonly CardText[]): string {
    return parts.map(part => 'value' in part ? part.value : part.text).join('');
}

/** The arguments' confirmation id before they parse: enough to refuse a card this build cannot show. */
export function confirmationIdOf(args: Record<string, unknown>): string {
    return typeof args['confirmationId'] === 'string' ? args['confirmationId'] : '';
}
