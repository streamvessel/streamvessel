import {
    afterNextRender, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, Injector, input, output, signal, ViewEncapsulation,
} from '@angular/core';
import { ChatToolCall } from '../chat/chat-rows';
import {
    ALLOW, CardChoice, CardText, CardTone, CardWeight, CONFIRM_CHANGE_ARGS, ConfirmChangeArgs, ConfirmChangeResult, confirmationIdOf, DENY,
    lineWeight, NO_ANSWER, plainText, UNREADABLE_CARD,
} from './confirm-change';
import { AssistantContextService } from '../assistant-context.service';
import { versioningOutcome, VersioningTurnedOn } from './confirm-change-offers.component';
import { storageClassNote } from './storage-class-notes';

/** Danger draws its own filled triangle. */
const TONE_ICONS: Record<CardTone, string> = { INFO: 'pi-info-circle', WARN: 'pi-exclamation-triangle', DANGER: 'pi-exclamation-triangle' };
const TONE_WORDS: Record<CardTone, string> = { INFO: 'Note', WARN: 'Warning', DANGER: 'Danger' };

/**
 * The line an answered card keeps, in parts. A name in it is a value, unlinked: the line sits inside the
 * button that opens the card.
 */
export function outcomeLine(call: ChatToolCall, args: ConfirmChangeArgs | null): CardText[] | null {
    if (call.status !== 'complete' || call.choice === undefined) return null;
    if (call.choice === NO_ANSWER) return [{ text: 'Skipped: you sent a new message. Nothing was changed.' }];
    if (call.choice === ALLOW && call.writeNotRun) return [{ text: `Allowed, but not done: ${call.writeNotRun.why}` }];
    const chosen = args?.choices.find(choice => choice.id === call.choice);
    if (chosen) return unlinked(chosen.answeredParts ?? [{ text: chosen.answered }]);
    return [{ text: call.choice === DENY ? 'Not allowed.' : 'Answered.' }];
}

function unlinked(parts: readonly CardText[]): CardText[] {
    return parts.map(part => 'value' in part ? { value: part.value } : { text: part.text });
}

/** How many files a card lists before it counts the rest. */
const LIST_SHOWN = 5;

/**
 * A question the assistant asks before it goes on: the server writes its title, lines, facts, list,
 * choices and footnote, and the card shows them as they come, in that order. The buttons are one row:
 * the choices in their order, then the offers it knows (`ConfirmChangeOffersComponent`), then the
 * refusal. Once answered, the card is one row saying what was decided, which opens to the question.
 * A card that does not parse offers only to refuse it, so it never waits on an answer the user cannot
 * give.
 */

@Component({
    styleUrl: './confirm-change-card.component.scss',
    // Unscoped: the rules reach the values and offers drawn inside the card.
    encapsulation: ViewEncapsulation.None,
    selector: 'app-confirm-change-card',
    templateUrl: './confirm-change-card.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class ConfirmChangeCardComponent {
    readonly toolCall = input.required<ChatToolCall>();
    /** The user's answer, which the chat sends to the server as the call's result. */
    readonly respond = output<ConfirmChangeResult>();

    /** Versioning was turned on from this card, which then answered Allow. */
    protected readonly turnedOn = signal<VersioningTurnedOn | null>(null);

    /** Null while the arguments stream, and for a card this build cannot read. */
    protected readonly card = computed<ConfirmChangeArgs | null>(() => {
        const result = CONFIRM_CHANGE_ARGS.safeParse(this.toolCall().args);
        return result.success ? result.data : null;
    });
    /**
     * The card's lines, where a storage class change on a provider the notes know says what that class
     * means there in place of the general reason (the muted line).
     */
    protected readonly lines = computed<readonly (readonly CardText[])[]>(() => {
        const card = this.card();
        if (!card) return [];
        const connectionId = card.title.flatMap(part => 'value' in part && part.place ? [part.place.connectionId] : [])[0];
        const note = connectionId ? storageClassNote(this.context.notedProvider(connectionId), card.storageClass?.to) : null;
        if (!note) return card.lines;
        return card.lines.map(line => lineWeight(line) === 'MUTED' ? [{ text: note, weight: 'MUTED' as const }] : line);
    });
    /** The arguments have all come, and do not parse. */
    protected readonly unreadable = computed(() => !this.card() && this.toolCall().status !== 'in-progress');
    protected readonly waiting = computed(() => (!!this.card() || this.unreadable()) && this.toolCall().status === 'executing');
    protected readonly label = computed(() => {
        const card = this.card();
        if (card) return plainText(card.title);
        return this.unreadable() ? 'A question that can\'t be shown' : 'A question';
    });
    protected readonly tone = computed<CardTone>(() => this.card()?.tone ?? 'WARN');
    protected readonly icon = computed(() => TONE_ICONS[this.tone()]);
    protected readonly toneWord = computed(() => TONE_WORDS[this.card()?.tone ?? 'WARN']);
    /** The label of the choice an offer answers with, when the card has it. */
    protected readonly allowLabel = computed(() => this.card()?.choices.find(choice => choice.id === ALLOW)?.label ?? null);
    protected readonly denyLabel = computed(() => this.card()?.choices.find(choice => choice.id === DENY)?.label ?? null);
    protected readonly outcomeParts = computed(() => {
        const line = outcomeLine(this.toolCall(), this.card());
        const turnedOn = this.turnedOn();
        if (!line || !turnedOn || this.toolCall().choice !== ALLOW || this.toolCall().writeNotRun) return line;
        const offer = this.card()?.offers.find(known => known.type === 'TURN_ON_VERSIONING' && known.bucket === turnedOn.bucket);
        const answered = offer?.type === 'TURN_ON_VERSIONING' && offer.answered ? unlinked(offer.answered) : line;
        return versioningOutcome(answered, turnedOn);
    });
    protected readonly outcome = computed(() => {
        const parts = this.outcomeParts();
        return parts ? plainText(parts) : null;
    });
    /** Answered: the card is the one row of its answer. */
    protected readonly answered = computed(() => !!this.card() && this.outcome() !== null);
    /** The user opened an answered card to read the question again. */
    protected readonly expanded = signal(false);
    protected readonly collapsed = computed(() => this.answered() && !this.expanded());
    /** Every choice but the refusal, in the server's order. */
    protected readonly actions = computed(() => (this.card()?.choices ?? []).filter(choice => choice.id !== DENY));
    /** The refusal, drawn last, as text. */
    protected readonly refusal = computed(() => this.card()?.choices.find(choice => choice.id === DENY) ?? null);
    protected readonly unreadableText = UNREADABLE_CARD;
    protected readonly listOpened = signal(false);
    /** The first files, then a count of the rest: a long list never scrolls inside the card. */
    protected readonly listShown = computed(() => {
        const list = this.card()?.list;
        if (!list || (!list.items.length && !list.more)) {
            return null;
        }
        const items = this.listOpened() ? list.items : list.items.slice(0, LIST_SHOWN);
        const hidden = list.items.length - items.length;
        return { items, hidden, more: list.more + hidden };
    });

    constructor(private context: AssistantContextService) {
        // A card that comes up asking takes focus once, so the keyboard reaches its answers. The card
        // itself, never a button: the first choice may be the one that cannot be undone.
        const host: ElementRef<HTMLElement> = inject(ElementRef);
        const injector = inject(Injector);
        let focused = false;
        effect(() => {
            if (!this.waiting() || focused) return;
            focused = true;
            afterNextRender(() => host.nativeElement.querySelector<HTMLElement>('.confirm-change-card')?.focus(), { injector });
        });
    }

    protected weightOf(line: readonly CardText[]): CardWeight | null {
        return lineWeight(line);
    }

    protected severity(choice: CardChoice): 'danger' | 'secondary' | undefined {
        return choice.style === 'DANGER' ? 'danger' : choice.style === 'PLAIN' ? 'secondary' : undefined;
    }

    choose(choice: string): void {
        if (this.toolCall().status !== 'executing') return;
        const card = this.card();
        if (!card && !this.unreadable()) return;
        this.respond.emit({ confirmationId: card?.confirmationId ?? confirmationIdOf(this.toolCall().args), choice });
    }

    /** Versioning is on now: the card answers Allow. */
    versioningTurnedOn(turnedOn: VersioningTurnedOn): void {
        this.turnedOn.set(turnedOn);
        this.choose(ALLOW);
    }

    protected readonly deny = DENY;
}
