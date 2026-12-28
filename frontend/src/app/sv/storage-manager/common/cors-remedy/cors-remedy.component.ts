import {
    ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output,
    SimpleChanges,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MessageService } from 'primeng/api';
import { Subscription } from 'rxjs';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { AnalyticsService, CorsFixDiagnosis, CorsFixPlace } from '../../../../service/analytics.service';
import { BrowserReadBlocked } from './browser-read-blocked';
import { corsRuleAddedToast } from './cors-rule-added';
import { AllowReadOutcome, BrowserReadDiagnosis, NotCorsReason } from './read-diagnosis';
import { providerNameAtStart } from '../../../../service/server-config/provider-name';

/** What could not be read: one file, a folder's logs, an archive, or a download's first file. */
export type CorsRemedySubject = 'file' | 'logs' | 'archive' | 'files';

type Action = 'allow' | 'retry' | 'download';

const SUBJECT_WORDS: Record<CorsRemedySubject, {
    blocked: string; couldNot: string; cantRead: string; checking: string; allow: string;
}> = {
    file: {
        blocked: 'Your browser blocked reading this file', couldNot: 'The browser couldn\'t read this file',
        cantRead: 'This file can\'t be read in the browser', checking: 'this file', allow: 'Allow and try again',
    },
    logs: {
        blocked: 'Your browser blocked reading these logs', couldNot: 'The browser couldn\'t read these logs',
        cantRead: 'These logs can\'t be read in the browser', checking: 'these logs', allow: 'Allow and load the logs',
    },
    archive: {
        blocked: 'Your browser blocked opening this archive', couldNot: 'The browser couldn\'t open this archive',
        cantRead: 'This archive can\'t be read in the browser', checking: 'this archive', allow: 'Allow and try again',
    },
    files: {
        blocked: 'Your browser blocked reading these files', couldNot: 'The browser couldn\'t read the first file',
        cantRead: 'These files can\'t be read in the browser', checking: 'the first file', allow: 'Allow and continue',
    },
};

const WARN = 'pi pi-exclamation-triangle';
const KEEPS_OTHER_RULES = 'the bucket\'s other rules stay as they are.';

type Phase =
    | { kind: 'checking' }
    /** The connector cannot diagnose: the error's own message stands. */
    | { kind: 'plain' }
    | { kind: 'diagnosed'; found: BrowserReadDiagnosis }
    | { kind: 'applying'; found: BrowserReadDiagnosis }
    | { kind: 'refused'; found: BrowserReadDiagnosis; reason: string | null }
    | { kind: 'still-failing'; found: BrowserReadDiagnosis };

/** One state's words. The body reads `lead`, the bucket's name as code, then `tail`. */
interface Wording {
    icon: string;
    title: string;
    lead?: string;
    bucket?: string;
    tail?: string;
    /** What is known to be fine, shown above the body. */
    chip?: string;
    /** The provider's own words. */
    said?: string | null;
    actions: Action[];
    /** The primary button's label while the fix runs. */
    busy?: string;
}

function notTheCause(bucket: string): Pick<Wording, 'chip' | 'lead'> {
    return {
        chip: `CORS on ${bucket} allows this app`,
        lead: 'So CORS wasn\'t the cause. The file may be stored compressed (with a Content-Encoding), which '
            + 'browsers can\'t read in parts, or something between your browser and the storage is blocking it.',
    };
}

const NOT_CORS: Record<NotCorsReason, (bucket: string) => Pick<Wording, 'chip' | 'lead' | 'bucket' | 'tail'>> = {
    'http': () => ({ lead: 'This connection uses http://, and browsers read files from this app only over https.' }),
    'not-supported': bucket => ({
        lead: 'This provider doesn\'t support CORS rules, so the browser can\'t read from bucket ', bucket, tail: '.',
    }),
    'content-encoding': () => ({ lead: 'It is stored compressed (with a Content-Encoding), which browsers can\'t read in parts.' }),
    'rule-present': notTheCause,
    'provider-managed': bucket => ({
        lead: `${providerNameAtStart()} sets the CORS rules on bucket `, bucket,
        tail: ', so they can\'t be changed here. If this keeps happening, contact them.',
    }),
};

/**
 * The answer to a read the browser refused (`BrowserReadBlocked`), in every place that reads
 * a bucket from the page. It asks the connector for the cause before blaming CORS, offers the
 * owner "Allow and try again", and emits `fixed` once a read passes, for the host to read again.
 */
@Component({
    selector: 'app-cors-remedy',
    templateUrl: './cors-remedy.component.html',
    styleUrls: ['./cors-remedy.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class CorsRemedyComponent implements OnChanges {
    private readonly connectors = inject(ConnectorRegistry);
    private readonly analytics = inject(AnalyticsService);
    private readonly messages = inject(MessageService);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly destroyRef = inject(DestroyRef);

    @Input({ required: true }) failure!: BrowserReadBlocked;
    @Input({ required: true }) place!: CorsFixPlace;
    @Input() subject: CorsRemedySubject = 'file';
    /** For the logs: how many files could not be read. */
    @Input() fileCount = 0;
    @Input() offersDownload = true;

    /** A read passed after the rule went in: the host reads again. */
    @Output() readonly fixed = new EventEmitter<void>();
    @Output() readonly retry = new EventEmitter<void>();
    @Output() readonly download = new EventEmitter<void>();

    phase: Phase = { kind: 'checking' };
    wording!: Wording;
    confirming = false;
    /** Where this app is served from, as the rule names it. */
    readonly site = location.host;

    private checking?: Subscription;
    private applying?: Subscription;

    ngOnChanges(changes: SimpleChanges): void {
        if (changes['failure']) {
            this.diagnose();
        } else {
            this.show(this.phase);
        }
    }

    get connectionName(): string {
        return 'found' in this.phase ? this.phase.found.connectionName : '';
    }

    get allowLabel(): string {
        return this.wording.busy ?? SUBJECT_WORDS[this.subject].allow;
    }

    act(action: Action): void {
        if (action === 'download') { this.download.emit(); return; }
        if (action === 'retry') { this.retry.emit(); return; }
        if (this.phase.kind !== 'diagnosed') { return; }
        if (this.phase.found.fix === 'confirm') {
            this.confirming = true;
            return;
        }
        this.allow(this.phase.found);
    }

    confirmAllow(): void {
        this.confirming = false;
        if (this.phase.kind === 'diagnosed') { this.allow(this.phase.found); }
    }

    private show(phase: Phase): void {
        this.phase = phase;
        const wording = this.wordingFor(phase);
        this.wording = this.offersDownload ? wording : { ...wording, actions: wording.actions.filter(a => a !== 'download') };
        this.cdr.markForCheck();
    }

    private diagnose(): void {
        this.checking?.unsubscribe();
        this.applying?.unsubscribe();
        const connector = this.connectors.for(this.failure.scope);
        if (!connector.diagnoseBrowserRead || !connector.allowBrowserRead) {
            this.show({ kind: 'plain' });
            return;
        }
        this.show({ kind: 'checking' });
        this.checking = connector.diagnoseBrowserRead(this.failure)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: found => {
                    this.show({ kind: 'diagnosed', found });
                    this.analytics.trackCorsFixOffered(this.place, analyticsDiagnosis(found),
                        found.diagnosis.kind !== 'cors' ? 'none' : found.fix === 'ask-owner' ? 'ask_owner' : found.fix);
                },
                error: () => this.show({ kind: 'plain' }),
            });
    }

    private allow(found: BrowserReadDiagnosis): void {
        const allow$ = this.connectors.for(this.failure.scope).allowBrowserRead?.(this.failure);
        if (!allow$) { return; }
        this.show({ kind: 'applying', found });
        this.analytics.trackCorsFixApplied(this.place);
        this.applying = allow$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(outcome => this.settle(found, outcome));
    }

    private settle(found: BrowserReadDiagnosis, outcome: AllowReadOutcome): void {
        this.analytics.trackCorsFixResult(this.place, outcome.result === 'still-failing' ? 'still_failing' : outcome.result);
        if (outcome.result === 'worked') {
            this.messages.add(corsRuleAddedToast(found.bucket));
            this.fixed.emit();
            return;
        }
        this.show(outcome.result === 'refused'
            ? { kind: 'refused', found, reason: outcome.reason }
            : { kind: 'still-failing', found });
    }

    private wordingFor(phase: Phase): Wording {
        const words = SUBJECT_WORDS[this.subject];
        switch (phase.kind) {
            case 'checking':
                return { icon: 'pi pi-spin pi-spinner', title: `Checking why the browser couldn't read ${words.checking}…`, actions: [] };
            case 'plain':
                return { icon: WARN, title: words.couldNot, lead: this.failure.message, actions: ['retry', 'download'] };
            case 'refused':
                return {
                    icon: WARN, title: 'Couldn\'t change the bucket\'s CORS rules',
                    lead: 'StreamVessel couldn\'t add its rule to ', bucket: phase.found.bucket,
                    tail: '. The connection\'s keys may lack s3:PutBucketCORS: grant it, or add the rule in your '
                        + 'provider\'s console, then try again.',
                    said: phase.reason, actions: ['download', 'retry'],
                };
            case 'still-failing':
                return { icon: WARN, title: words.cantRead, ...notTheCause(phase.found.bucket), actions: ['download', 'retry'] };
            case 'diagnosed':
                return this.diagnosedWording(phase.found);
            case 'applying':
                return { ...this.diagnosedWording(phase.found), busy: `Allowing CORS on ${phase.found.bucket} and trying again…` };
        }
    }

    private diagnosedWording(found: BrowserReadDiagnosis): Wording {
        const words = SUBJECT_WORDS[this.subject];
        const none = this.subject !== 'logs' || this.fileCount < 1 ? ''
            : this.fileCount === 1 ? 'The log file could not be read. ' : `None of the ${this.fileCount} files could be read. `;
        const { diagnosis, bucket } = found;
        if (diagnosis.kind === 'unreachable') {
            return {
                icon: 'pi pi-wifi', title: 'Couldn\'t reach the storage',
                lead: `${none}Your browser couldn't connect to the storage for `, bucket,
                tail: '. Check your internet connection, VPN or ad blocker; the storage address may also be '
                    + 'unreachable from this network.',
                actions: ['retry', 'download'],
            };
        }
        if (diagnosis.kind === 'not-cors') {
            const cause = NOT_CORS[diagnosis.reason](bucket);
            // A rule already in place may yet be the answer once whatever else blocked the read is gone.
            return { icon: WARN, title: words.cantRead, ...cause, lead: none + cause.lead, actions: ['download', 'retry'] };
        }
        const askOwner = found.fix === 'ask-owner';
        const actions: Action[] = askOwner ? ['download', 'retry'] : ['allow', 'download'];
        if (diagnosis.sure) {
            return {
                icon: WARN, title: words.blocked, lead: `${none}Bucket `, bucket, actions,
                tail: ` has no CORS rule that lets ${this.site} read from it. ` + (askOwner
                    ? 'Only the owner of this connection can add one: ask them to press Apply CORS on the connection, then try again.'
                    : `StreamVessel can add its rule to this bucket; ${KEEPS_OTHER_RULES}`),
            };
        }
        return askOwner
            ? { icon: WARN, title: words.couldNot, lead: `${none}If this keeps happening, the CORS rules on bucket `, bucket,
                tail: ' may be the cause; the connection\'s owner can check them.', actions }
            : { icon: WARN, title: words.couldNot, lead: `${none}This is most likely the CORS rules on bucket `, bucket,
                tail: `. StreamVessel can add its rule to this bucket and try again; ${KEEPS_OTHER_RULES}`, actions };
    }
}

function analyticsDiagnosis(found: BrowserReadDiagnosis): CorsFixDiagnosis {
    switch (found.diagnosis.kind) {
        case 'cors': return found.diagnosis.sure ? 'cors_sure' : 'cors_likely';
        case 'unreachable': return 'unreachable';
        case 'not-cors': return 'not_cors';
    }
}
