import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ClipboardService } from '../../../../service/clipboard.service';
import {
    DEFAULT_OLD_VERSION_DAYS, isVersioningNotSupported, NO_VERSIONING_TO_TURN_ON, VERSIONING_WARNING,
} from '../../versioning-requests/versioning-requests.service';
import { AssistantApiService } from '../api/assistant-api.service';
import { OldVersionExpiry } from '../api/assistant-api.types';
import { AssistantContextService } from '../assistant-context.service';
import { errorCodeOf, wordsFor } from '../assistant-errors';
import { CardOffer } from './confirm-change';

type TurnOnOffer = Extract<CardOffer, { type: 'TURN_ON_VERSIONING' }>;
type AskOwnerOffer = Extract<CardOffer, { type: 'ASK_OWNER' }>;

/** Said after versioning was turned on from a card; null when old versions expire as asked. */
export function oldVersionsNote(expiry: OldVersionExpiry | undefined): string | null {
    if (expiry === 'KEPT_UNTIL_DELETED' || expiry === 'NOT_SUPPORTED') {
        return 'Versioning is on. This storage cannot remove old versions by itself: they are kept until deleted.';
    }
    if (expiry === 'FAILED') {
        return 'Versioning is on, but the rule that removes old versions could not be added: they are kept until deleted.';
    }
    return null;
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
    /** Versioning is on: the card answers Allow, with a note when old versions are kept. */
    readonly turnedOn = output<string | null>();

    protected readonly step = signal<'offers' | 'turn-on'>('offers');
    protected readonly busy = signal(false);
    protected readonly problem = signal<string | null>(null);
    protected readonly refusedText = signal<string | null>(null);
    /** Owners asked from this card, by bucket. */
    protected readonly asked = signal<ReadonlySet<string>>(new Set());
    /** A turn-on the storage answered `VersioningNotSupported`. */
    private readonly unsupported = signal(false);
    protected days = DEFAULT_OLD_VERSION_DAYS;
    protected readonly versioningWarning = VERSIONING_WARNING;

    protected readonly turnOn = computed<TurnOnOffer | null>(() => {
        if (this.allowLabel() === null || this.unsupported()) return null;
        const offer = this.offers().find((o): o is TurnOnOffer => o.type === 'TURN_ON_VERSIONING');
        return offer && !this.context.lacksVersioning(offer.connectionId) ? offer : null;
    });
    protected readonly askOwners = computed(() => this.offers().filter((o): o is AskOwnerOffer => o.type === 'ASK_OWNER'));
    protected readonly turnOnLabel = computed(() => `Turn on versioning, then ${(this.allowLabel() ?? '').toLowerCase()}`);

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
        this.api.turnOnVersioning(offer.connectionId, offer.bucket, this.days).subscribe({
            next: change => {
                this.busy.set(false);
                this.turnedOn.emit(oldVersionsNote(change.oldVersionExpiry));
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
