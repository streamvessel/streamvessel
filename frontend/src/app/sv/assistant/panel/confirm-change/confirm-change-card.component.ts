import {
    afterNextRender, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, Injector, input, output, signal, ViewEncapsulation,
} from '@angular/core';
import { ChatToolCall } from '../chat/chat-rows';
import { PlacePart } from '../places/place';
import { versioningOn } from '../api/assistant-api.types';
import { AssistantContextService } from '../assistant-context.service';
import {
    changeTitle, CONFIRM_CHANGE_ARGS, ConfirmChangeArgs, ConfirmChangeResult, folderParts, keyLinks, listFacts, overwritesLine, resultPlace,
    undoLine, unlisted, whereParts, withStorageFacts,
} from './confirm-change';
import { ConsentGiven } from './confirm-change-consent.component';
import { allowAlwaysLabel, consentPath, isShared, ownerName } from './consent';

/**
 * A change the assistant asks about: what changes, where, and whether it can be undone, then Allow once,
 * Don't do it, or "Don't ask again" (its own step, `ConfirmChangeConsentComponent`). The answer carries
 * only the decision.
 */
@Component({
    styleUrl: './confirm-change-card.component.scss',
    // Unscoped: the rules reach the consent step drawn inside the card.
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

    protected readonly step = signal<'ask' | 'consent'>('ask');
    /** Set once the owner was asked from this card: the card goes back to its first step. */
    protected readonly askedOwner = signal(false);
    /** Said under the outcome after "Don't ask again", when versioning was turned on or consent refused. */
    protected readonly consentNote = signal<string | null>(null);
    /** Versioning the user turned on from this card, which its arguments predate. */
    private readonly turnedOn = signal(false);
    /** A turn-on from this card that the storage answered `VersioningNotSupported`. */
    private readonly noVersioning = signal(false);

    /** Null until the arguments have all arrived and parse. */
    protected readonly full = computed<ConfirmChangeArgs | null>(() => {
        const result = CONFIRM_CHANGE_ARGS.safeParse(this.toolCall().args);
        return result.success ? result.data : null;
    });
    protected readonly waiting = computed(() => !!this.full() && this.toolCall().status === 'executing');
    protected readonly title = computed(() => changeTitle(this.full()));
    /** The place the change writes: a copy's or move's destination, else the connection. */
    protected readonly written = computed(() => this.full().destination ?? this.full().connection);
    protected readonly shared = computed(() => isShared(this.full(), this.context.owns(this.written().connectionId)));
    protected readonly owner = computed(() => ownerName(this.full()));
    protected readonly askedNote = computed(() => {
        const owner = this.owner();
        return `${owner[0].toUpperCase()}${owner.slice(1)} was asked. For this change, choose now:`;
    });
    protected readonly where = computed(() => whereParts(this.full(), this.shared() ? this.owner() : null));
    protected readonly folder = computed(() => folderParts(this.full()));
    protected readonly keys = computed(() => keyLinks(this.full()));
    /** An allowed change leads to where its files are now. */
    protected readonly result = computed(() => resultPlace(this.full()));
    protected readonly facts = computed(() => listFacts(this.full()));
    protected readonly overwrites = computed(() => overwritesLine(this.full()));
    protected readonly more = computed(() => unlisted(this.full()));
    /** The connection of the bucket whose versioning the server read: a move's source, else the bucket written. */
    private readonly changedConnectionId = computed(() =>
        (this.full().action === 'MOVE' ? this.full().connection : this.written()).connectionId);
    /** Someone else's bucket loses the files: the consent warning names its owner. */
    protected readonly changedShared = computed(() => isShared(this.full(), this.context.owns(this.changedConnectionId())));
    /** A boolean, so a refreshed connection list reruns nothing below unless the answer changes. */
    private readonly lacksVersioning = computed(() => this.noVersioning() || this.context.lacksVersioning(this.changedConnectionId()));
    /** The arguments with what the web app knows of the bucket's storage (`withStorageFacts`). */
    protected readonly asKnown = computed(() => withStorageFacts(this.full(), this.lacksVersioning()));
    private readonly versioningNow = computed(() => this.turnedOn() ? 'ON' as const : this.asKnown().versioning);
    protected readonly versioning = computed(() => undoLine({ ...this.full(), versioning: this.versioningNow() }));
    /** Neutral for a creation and with versioning on: neither is an undo the app itself offers. */
    protected readonly undoTone = computed<'neutral' | 'warn'>(() =>
        this.full().action === 'CREATE' || versioningOn(this.versioningNow()) ? 'neutral' : 'warn');
    protected readonly path = computed(() => consentPath(this.asKnown(), this.context.owns(this.changedConnectionId())));
    protected readonly allowAlways = computed(() => allowAlwaysLabel(this.full()));
    /** On the card itself, once answered: the panel's, or the server's NO_ANSWER. */
    protected readonly decision = computed(() => this.toolCall().status === 'complete' ? this.toolCall().decision ?? null : null);

    constructor(private context: AssistantContextService) {
        // A card that comes up asking takes focus once, so the keyboard reaches its answers.
        const host: ElementRef<HTMLElement> = inject(ElementRef);
        const injector = inject(Injector);
        let focused = false;
        effect(() => {
            if (!this.waiting() || focused) return;
            focused = true;
            afterNextRender(() => host.nativeElement.querySelector<HTMLElement>('.confirm-change-card')?.focus(), { injector });
        });
    }

    protected trackKey(index: number, part: PlacePart): string {
        return typeof part === 'string' ? part : part.place.path;
    }

    allowOnce(): void {
        this.answer('ALLOW');
    }

    deny(): void {
        this.answer('DENY');
    }

    consentGiven(given: ConsentGiven): void {
        this.consentNote.set(given.note);
        this.turnedOn.set(given.turnedOn);
        this.answer('ALLOW');
    }

    versioningNotSupported(): void {
        this.noVersioning.set(true);
    }

    ownerAsked(): void {
        this.askedOwner.set(true);
        this.step.set('ask');
    }

    private answer(decision: ConfirmChangeResult['decision']): void {
        const args = this.full();
        if (this.toolCall().status !== 'executing' || !args) return;
        this.respond.emit({ confirmationId: args.confirmationId, decision });
    }
}
