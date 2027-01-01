import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ClipboardService } from '../../../../service/clipboard.service';
import {
    clampOldVersionDays, DEFAULT_OLD_VERSION_DAYS, isVersioningNotSupported, NO_VERSIONING_TO_TURN_ON, VERSIONING_WARNING,
} from '../../versioning-requests/versioning-requests.service';
import { plural } from '../../../storage-manager/common/plural';
import { AssistantApiService } from '../api/assistant-api.service';
import { OldVersionExpiry } from '../api/assistant-api.types';
import { AssistantContextService } from '../assistant-context.service';
import { errorCodeOf, wordsFor } from '../assistant-errors';
import { CardOffer, CardText } from './confirm-change';

type TurnOnOffer = Extract<CardOffer, { type: 'TURN_ON_VERSIONING' }>;
type AskOwnerOffer = Extract<CardOffer, { type: 'ASK_OWNER' }>;

/** Versioning was turned on from a card: in which bucket, keeping old versions how long, and what the storage did. */
export interface VersioningTurnedOn {
    bucket: string;
    days: number;
    expiry: OldVersionExpiry | undefined;
}

/**
 * The answered row of a card allowed after versioning was turned on: "Versioning is on in app-logs. Allowed:
 * delete 8 folders. They can be brought back for 30 days." `answered` is the offer's Allow line, which does
 * not name the bucket again, or else the choice's.
 */
export function versioningOutcome(answered: readonly CardText[], turnedOn: VersioningTurnedOn): CardText[] {
    const on: CardText[] = [{ text: 'Versioning is on in ' }, { value: turnedOn.bucket }, { text: '. ' }, ...answered];
    if (turnedOn.expiry === 'KEPT_UNTIL_DELETED' || turnedOn.expiry === 'NOT_SUPPORTED') {
        return [...on, { text: ' They can be brought back: this storage keeps old versions until they are deleted.' }];
    }
    if (turnedOn.expiry === 'FAILED') {
        return [...on, { text: ' They can be brought back, but the rule that removes old versions could not be added: they are kept until deleted.' }];
    }
    return [...on, { text: ` They can be brought back for ${plural(turnedOn.days, 'day')}.` }];
}

export function versioningRequestText(bucket: string): string {
    return `Please turn on versioning for the bucket "${bucket}", so that files changed or deleted there `
        + `keep their earlier versions. Old versions can be removed automatically after ${DEFAULT_OLD_VERSION_DAYS} days.`;
}

/**
 * What a card offers beside its choices (`offers`): turn on versioning in the bucket, then allow; or
 * ask the bucket's owner to turn it on, which answers nothing. Offers this build does not know never
 * reach it. A storage the web app knows has no versioning is offered no turn-on.
 */
@Component({
    selector: 'app-confirm-change-offers',
    templateUrl: './confirm-change-offers.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class ConfirmChangeOffersComponent {
    readonly offers = input.required<readonly CardOffer[]>();
    /** The label of the card's Allow choice, which a turn-on ends in; null when the card has none. */
    readonly allowLabel = input<string | null>(null);
    /** The label of the card's refusal, named after the owner is asked. */
    readonly denyLabel = input<string | null>(null);
    /** Versioning is on: the card answers Allow. */
    readonly turnedOn = output<VersioningTurnedOn>();

    protected readonly step = signal<'offers' | 'turn-on'>('offers');
    protected readonly busy = signal(false);
    protected readonly problem = signal<string | null>(null);
    protected readonly refusedText = signal<string | null>(null);
    /** Owners asked from this card, by bucket. */
    protected readonly asked = signal<ReadonlySet<string>>(new Set());
    /** A turn-on the storage answered `VersioningNotSupported`. */
    private readonly unsupported = signal(false);
    protected days = DEFAULT_OLD_VERSION_DAYS;
    protected readonly warning = VERSIONING_WARNING;

    protected readonly turnOn = computed<TurnOnOffer | null>(() => {
        if (this.allowLabel() === null || this.unsupported()) return null;
        const offer = this.offers().find((o): o is TurnOnOffer => o.type === 'TURN_ON_VERSIONING');
        return offer && !this.context.lacksVersioning(offer.connectionId) ? offer : null;
    });
    protected readonly askOwners = computed(() => this.offers().filter((o): o is AskOwnerOffer => o.type === 'ASK_OWNER'));
    protected readonly turnOnLabel = computed(() => `Turn on, then ${(this.allowLabel() ?? '').toLowerCase()}`);
    /** After the owner was asked: the card's own buttons still answer it. */
    protected readonly chooseNow = computed(() => {
        const allow = this.allowLabel();
        const deny = this.denyLabel();
        return allow && deny ? `choose ${allow} or ${deny}` : 'choose an answer';
    });

    constructor(private api: AssistantApiService, private context: AssistantContextService,
                private clipboard: ClipboardService) {
    }

    protected ownerOf(offer: AskOwnerOffer): string {
        return offer.owner || 'the owner';
    }

    protected wasAsked(offer: AskOwnerOffer): boolean {
        return this.asked().has(`${offer.connectionId}|${offer.bucket}`);
    }

    turnOnVersioning(offer: TurnOnOffer): void {
        this.busy.set(true);
        this.problem.set(null);
        this.refusedText.set(null);
        const days = clampOldVersionDays(this.days);
        this.api.turnOnVersioning(offer.connectionId, offer.bucket, days).subscribe({
            next: change => {
                this.busy.set(false);
                this.turnedOn.emit({ bucket: offer.bucket, days, expiry: change.oldVersionExpiry });
            },
            error: (error: HttpErrorResponse) => {
                this.busy.set(false);
                this.step.set('offers');
                if (isVersioningNotSupported(error)) {
                    this.unsupported.set(true);
                    this.problem.set(NO_VERSIONING_TO_TURN_ON);
                } else if (error.status === 403) {
                    this.problem.set('The storage refused to turn on versioning. Pass this on to whoever manages the account:');
                    this.refusedText.set(versioningRequestText(offer.bucket));
                } else {
                    this.problem.set('Versioning could not be turned on. Try again, or answer the question.');
                }
            },
        });
    }

    /** Asking answers nothing: the card's choices stay. */
    askOwner(offer: AskOwnerOffer): void {
        this.problem.set(null);
        this.api.askOwner(offer.connectionId, offer.bucket).subscribe({
            next: () => this.asked.update(asked => new Set([...asked, `${offer.connectionId}|${offer.bucket}`])),
            error: (error: HttpErrorResponse) => {
                const code = errorCodeOf(error);
                this.problem.set(code ? wordsFor(code) : 'The owner could not be asked from here.');
            },
        });
    }

    copyRequest(text: string): void {
        void this.clipboard.copy(text, 'Copied the request');
    }
}
