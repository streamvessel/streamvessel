import { ChangeDetectionStrategy, Component, computed, input, OnInit, output, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ClipboardService } from '../../../../service/clipboard.service';
import {
    DEFAULT_OLD_VERSION_DAYS, isVersioningNotSupported, NO_VERSIONING_TO_TURN_ON, VERSIONING_WARNING,
} from '../../versioning-requests/versioning-requests.service';
import { AssistantApiService } from '../api/assistant-api.service';
import { errorCodeOf, wordsFor } from '../assistant-errors';
import { AssistantPanelState } from '../assistant-panel-state.service';
import { ConfirmChangeArgs } from './confirm-change';
import {
    changedPlace, consentLabel, ConsentPath, consentPlaces, consentWarning, oldVersionsNote, ownerName, turnOnLabel, versioningRequestText,
} from './consent';

/** What "Don't ask again" ended in: the card answers Allow, with a note when versioning was turned on. */
export interface ConsentGiven {
    note: string | null;
    turnedOn: boolean;
}

/**
 * The step "Don't ask again" opens on a card. Where versioning is on, consent is stored at once; where it
 * is off, the step says what that means here and offers what this bucket allows (`ConsentPath`). The
 * consent and versioning calls are made here; the card's answer carries only Allow.
 */
@Component({
    selector: 'app-confirm-change-consent',
    templateUrl: './confirm-change-consent.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class ConfirmChangeConsentComponent implements OnInit {
    readonly args = input.required<ConfirmChangeArgs>();
    readonly path = input.required<ConsentPath>();
    /** The owner was asked from this card already. */
    readonly askedOwner = input(false);
    /** Someone else's bucket: the warning names its owner. */
    readonly shared = input(false);
    readonly given = output<ConsentGiven>();
    readonly back = output<void>();
    readonly asked = output<void>();
    /** The storage answered the turn-on `VersioningNotSupported`: the card then reads its versioning as NOT_SUPPORTED. */
    readonly unsupported = output<void>();

    protected readonly busy = signal(false);
    protected readonly problem = signal<string | null>(null);
    protected readonly refusedText = signal<string | null>(null);
    protected days = DEFAULT_OLD_VERSION_DAYS;
    protected readonly versioningWarning = VERSIONING_WARNING;

    protected readonly changed = computed(() => changedPlace(this.args()));
    protected readonly warning = computed(() => consentWarning(this.args(), this.path(), this.shared()));
    protected readonly consentAnyway = computed(() => consentLabel(this.args()));
    protected readonly turnOn = computed(() => turnOnLabel(this.args()));
    protected readonly askLabel = computed(() => `Ask ${ownerName(this.args())} to turn on versioning`);
    protected readonly requestText = computed(() => {
        const place = this.changed();
        return place ? versioningRequestText(place) : '';
    });

    constructor(private state: AssistantPanelState, private api: AssistantApiService, private clipboard: ClipboardService) {
    }

    ngOnInit(): void {
        // Versioning is on: nothing to explain, the choice is stored at once.
        if (this.path() === 'stored') this.storeConsent();
    }

    storeConsent(note: string | null = null, turnedOn = false): void {
        this.busy.set(true);
        this.problem.set(null);
        this.state.addConsents(this.args().confirmationId, consentPlaces(this.args())).subscribe({
            next: () => this.given.emit({ note, turnedOn }),
            error: (error: HttpErrorResponse) => {
                // Of several buckets, the first may be stored and a later one refused: read them again.
                this.state.loadConsents();
                if (errorCodeOf(error) === 'ConsentNotOffered') {
                    this.given.emit({ note: `${wordsFor('ConsentNotOffered')} Allowed this once.`, turnedOn });
                } else {
                    this.fail('The choice could not be saved. Allow once, or try again.');
                }
            },
        });
    }

    turnOnVersioning(): void {
        const place = this.changed();
        if (!place) return;
        this.busy.set(true);
        this.problem.set(null);
        this.api.turnOnVersioning(place.connectionId, place.bucket, this.days).subscribe({
            next: change => {
                this.state.forgetVersioning(place.connectionId, place.bucket);
                this.storeConsent(oldVersionsNote(change.oldVersionExpiry), true);
            },
            error: (error: HttpErrorResponse) => {
                if (isVersioningNotSupported(error)) {
                    this.state.forgetVersioning(place.connectionId, place.bucket);
                    this.fail(NO_VERSIONING_TO_TURN_ON);
                    this.unsupported.emit();
                } else if (error.status === 403) {
                    this.refusedText.set(this.requestText());
                    this.fail('The storage refused to turn on versioning. Pass this on to whoever manages the account:');
                } else {
                    this.fail('Versioning could not be turned on. Allow once, or try again.');
                }
            },
        });
    }

    /** Asking does not answer this change: the card goes back to its first step, its choices in view. */
    askOwner(): void {
        const place = this.changed();
        if (!place) return;
        this.api.askOwner(place.connectionId, place.bucket).subscribe({
            next: () => this.asked.emit(),
            error: (error: HttpErrorResponse) => {
                const code = errorCodeOf(error);
                this.problem.set(code ? wordsFor(code) : 'The owner could not be asked from here.');
            },
        });
    }

    copyRequest(text: string): void {
        void this.clipboard.copy(text, 'Copied the request');
    }

    private fail(message: string): void {
        this.busy.set(false);
        this.problem.set(message);
    }
}
