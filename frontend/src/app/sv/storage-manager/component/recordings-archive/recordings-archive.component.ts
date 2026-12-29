import { Component, Injector, OnDestroy, OnInit, ChangeDetectionStrategy, signal, Type } from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Observable, Subscription } from 'rxjs';
import { AzureBlobConnection, Connection, isShareableConnection, RecordingsConnection } from '../../service/dto/connection';
import { S3Connection } from '../../service/dto/S3Connection';
import {
    ArchiveAfterCopy, ArchiveRule, ArchiveRunStatus, ArchiveSettings, RecordingFileKind, RecordingsApiService,
} from '../../connectors/recordings/recordings-api';
import { recordingsProvider, RecordingsProvider } from '../recordings-provider';
import { ArchiveScope, COMPANY_RECORDINGS } from '../../../../extension-points/company-recordings';
import { DEFAULT_CONNECTOR } from '../../connectors/connector-id';
import { rootNoun } from '../../connectors/connector-scheme';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { AppMessagesService, summarizeError } from '../../../../service/app-messages.service';

/** The archive of a recordings connection, Zoom's or Webex's: its connector picks the provider. */
export interface RecordingsArchiveData {
    connection: RecordingsConnection;
    /** The connections listed beside it; the owned S3 and Azure ones on the account are the destinations. */
    connections: readonly Connection[];
}

const KIND_LABELS: Record<RecordingFileKind, string> = {
    VIDEO: 'Video', AUDIO: 'Audio', TRANSCRIPT: 'Transcripts', CHAT: 'Chat', CAPTIONS: 'Closed captions',
    TIMELINE: 'Timelines', OTHER: 'Everything else',
};

export const ARCHIVE_INTERVALS = [
    { value: 1, label: 'Every hour' },
    { value: 6, label: 'Every 6 hours' },
    { value: 12, label: 'Every 12 hours' },
    { value: 24, label: 'Every day' },
    { value: 168, label: 'Every week' },
];

/** How long after the checked copy a recording goes to the trash; a saved rule's other count is added. */
const TRASH_DELAYS = [
    { value: 0, label: 'right away' },
    { value: 1, label: '1 day later' },
    { value: 7, label: '7 days later' },
    { value: 30, label: '30 days later' },
];

const RUN_OUTCOMES: Record<ArchiveRunStatus, string> = {
    OK: 'everything copied', PARTIAL: 'some files failed', FAILED: 'nothing could be copied', RUNNING: 'copying now',
};

type ArchiveDestination = S3Connection | AzureBlobConnection;

/** Where an archive can write: an S3 or Azure connection on the account that the user owns, as for sharing. */
export function archiveDestinations(connections: readonly Connection[]): ArchiveDestination[] {
    return connections.filter(isShareableConnection);
}

/** `yyyy-MM-dd`, the value a date input takes, in the reader's own calendar. */
function isoDate(date: Date): string {
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
    return local.toISOString().slice(0, 10);
}

@Component({
    selector: 'app-recordings-archive',
    templateUrl: './recordings-archive.component.html',
    styleUrls: ['./recordings-archive.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class RecordingsArchiveComponent implements OnInit, OnDestroy {

    readonly connection: RecordingsConnection;
    readonly provider: RecordingsProvider;
    readonly company: boolean;
    readonly destinations: ArchiveDestination[];
    readonly kindOptions: { kind: RecordingFileKind; label: string }[];
    readonly intervals = ARCHIVE_INTERVALS;
    /** The usual delays, plus a saved rule's other one. */
    trashDelays = TRASH_DELAYS;

    loading = true;
    loadError = '';
    busy = false;
    error = '';

    /** The saved rule, with its status. Null until one is saved. */
    rule: ArchiveRule | null = null;

    /**
     * The form is open on a saved rule. A saved rule opens on its summary; the form shows only
     * while there is no rule yet or while the user edits one, so a save visibly lands somewhere.
     */
    editing = false;

    /** A choice waiting for its confirmation, shown in place of the form. */
    confirming: 'delete' | 'stop' | null = null;
    private readonly title: string;
    /** The permanent delete's "I understand"; asked again each time. */
    understood = false;

    destinationConnectionId = '';
    destinationBucket = '';
    destinationPrefix: string;
    kinds: RecordingFileKind[];
    /** Whose recordings, on a company connection. A build without the picker keeps a saved rule's choice. */
    readonly scope: ArchiveScope = { everyone: true, userIds: [], users: [] };
    readonly scopePicker = signal<Type<unknown> | null>(null);
    afterCopy: ArchiveAfterCopy = 'KEEP';
    trashAfterDays = 7;
    intervalHours = 24;
    archiveFrom = isoDate(new Date(Date.now() - 30 * 24 * 3600_000));
    /** The summary's switch: moved on a click, put back if the save fails. */
    enabled = true;

    buckets: string[] = [];
    /** The connection `buckets` was listed for. */
    private bucketsOf = '';
    bucketsLoading = false;
    bucketsError = '';

    private readonly subscriptions = new Subscription();
    private bucketsRead?: Subscription;

    private readonly api: RecordingsApiService;

    constructor(private injector: Injector,
                private registry: ConnectorRegistry,
                private messages: AppMessagesService,
                private ref: DynamicDialogRef,
                private config: DynamicDialogConfig) {
        const data = config.data as RecordingsArchiveData;
        this.title = config.header ?? '';
        this.connection = data.connection;
        this.provider = recordingsProvider(data.connection.connector);
        this.api = injector.get(this.provider.api);
        this.kindOptions = this.provider.kinds.map(kind => ({ kind, label: KIND_LABELS[kind] }));
        this.kinds = [...this.provider.defaultKinds];
        this.destinationPrefix = this.provider.defaultPrefix;
        this.company = data.connection.grantKind === 'company';
        this.destinations = archiveDestinations(data.connections ?? []);
    }

    ngOnInit(): void {
        this.load();
        if (this.company) {
            this.loadUsers();
            this.loadScopePicker();
        }
    }

    ngOnDestroy(): void {
        this.subscriptions.unsubscribe();
        this.bucketsRead?.unsubscribe();
    }

    /** The summary of a saved rule, rather than the form. */
    get viewing(): boolean {
        return !!this.rule && !this.editing;
    }

    get canSave(): boolean {
        return !this.busy && !!this.destinationConnectionId && !!this.destinationBucket && this.kinds.length > 0
            && (this.scope.everyone || !this.company || this.scope.userIds.length > 0)
            && (this.afterCopy !== 'TRASH' || validDays(this.trashAfterDays)) && !!this.archiveFrom;
    }

    load(): void {
        this.loading = true;
        this.loadError = '';
        this.subscriptions.add(this.api.archive(this.cid).subscribe({
            next: rule => {
                this.loading = false;
                if (rule) {
                    this.adopt(rule);
                } else if (this.destinations.length === 1) {
                    this.pickDestination(this.destinations[0].connectionId);
                }
            },
            error: e => {
                this.loading = false;
                this.loadError = summarizeError(e, 'Could not read the archive settings');
            },
        }));
    }

    /** Opens the form; the bucket picker is listed only now, since the summary never shows it. */
    edit(): void {
        this.error = '';
        this.editing = true;
        if (this.bucketsOf !== this.destinationConnectionId || this.bucketsError
            || !this.buckets.includes(this.destinationBucket)) {
            this.loadBuckets(true);
        }
    }

    /** Leaves the form with the saved rule as it was. */
    cancelEdit(): void {
        if (this.rule) {
            this.adopt(this.rule);
        }
        this.error = '';
        this.editing = false;
    }

    /** Pauses or resumes a saved rule at once, from its summary. */
    setEnabled(enabled: boolean): void {
        if (this.busy || !this.rule) {
            return;
        }
        this.enabled = enabled;
        this.act(this.api.saveArchive(this.cid, { ...settingsOf(this.rule), enabled }), enabled ? 'Could not resume the archive'
            : 'Could not pause the archive', rule => {
            this.adopt(rule);
            this.messages.showSuccess(rule.enabled ? 'Archive resumed' : 'Archive paused');
        }, () => this.enabled = this.rule.enabled);
    }

    /** The user picked another connection; the bucket chosen belonged to the previous one. */
    pickDestination(connectionId: string): void {
        this.destinationConnectionId = connectionId;
        this.destinationBucket = '';
        this.loadBuckets(false);
    }

    /**
     * That connection's buckets, as the bucket picker lists them. `keepSaved` keeps a saved rule's
     * bucket choosable when the listing no longer shows it, rather than letting it vanish.
     */
    private loadBuckets(keepSaved: boolean): void {
        this.bucketsRead?.unsubscribe();
        this.buckets = [];
        this.bucketsError = '';
        const id = this.destinationConnectionId;
        this.bucketsOf = id;
        if (!id) {
            return;
        }
        const saved = keepSaved ? this.destinationBucket : '';
        this.bucketsLoading = true;
        this.bucketsRead = this.registry.for({ connectionId: id, rootId: '', connector: this.destination?.connector ?? DEFAULT_CONNECTOR })
            .listRoots(id).subscribe({
            next: buckets => {
                this.bucketsLoading = false;
                this.buckets = saved && !buckets.includes(saved) ? [saved, ...buckets] : buckets;
            },
            error: () => {
                this.bucketsLoading = false;
                this.bucketsError = `Could not list that connection's ${this.root}s.`;
                this.buckets = saved ? [saved] : [];
            },
        });
    }

    private get destination(): ArchiveDestination | undefined {
        return this.destinations.find(d => d.connectionId === this.destinationConnectionId);
    }

    /** What the chosen connection calls its bucket. */
    get root(): 'bucket' | 'container' {
        return rootNoun(this.destination?.connector);
    }

    /** A provider that removes whole recordings (Webex) needs every kind copied while they are trashed or deleted. */
    get kindsLocked(): boolean {
        return this.provider.trashesWholeRecordings && this.afterCopy !== 'KEEP';
    }

    /** Permanent delete is taken only once confirmed; the rest at once. */
    setAfterCopy(afterCopy: ArchiveAfterCopy): void {
        if (afterCopy === 'DELETE' && this.afterCopy !== 'DELETE') {
            this.understood = false;
            this.setConfirming('delete');
            return;
        }
        this.takeAfterCopy(afterCopy);
    }

    confirmDelete(): void {
        if (!this.understood) {
            return;
        }
        this.takeAfterCopy('DELETE');
        this.setConfirming(null);
    }

    cancelConfirm(): void {
        this.setConfirming(null);
        this.error = '';
    }

    private setConfirming(confirming: 'delete' | 'stop' | null): void {
        this.confirming = confirming;
        this.config.header = confirming === 'delete' ? `Delete recordings from ${this.provider.label} permanently?`
            : confirming === 'stop' ? `Remove the automation for ${this.connection.connectionName}?`
            : this.title;
    }

    private takeAfterCopy(afterCopy: ArchiveAfterCopy): void {
        this.afterCopy = afterCopy;
        if (this.kindsLocked) {
            this.kinds = [...this.provider.kinds];
        }
    }


    get runOutcome(): string {
        return this.rule?.lastRunStatus ? RUN_OUTCOMES[this.rule.lastRunStatus] ?? '' : '';
    }

    get counts(): string {
        return this.rule ? this.stats.map(s => `${s.value} ${s.label}`).join(', ') : '';
    }

    /** The count tiles; trashed and deleted show once the rule does that or has done it. */
    get stats(): { value: number; label: string; bad?: boolean }[] {
        const rule = this.rule;
        return [
            { value: rule.copied ?? 0, label: 'copied' },
            rule.trashed || rule.afterCopy === 'TRASH'
                ? { value: rule.trashed ?? 0, label: `moved to ${this.provider.trashName}` } : null,
            rule.deleted || rule.afterCopy === 'DELETE'
                ? { value: rule.deleted ?? 0, label: `deleted from ${this.provider.label}` } : null,
            { value: rule.failed ?? 0, label: 'failed', bad: !!rule.failed },
        ].filter(Boolean);
    }

    // The summary reads the saved rule, never the form.

    get destinationName(): string {
        return this.destinations.find(d => d.connectionId === this.rule.destinationConnectionId)?.connectionName
            ?? 'a connection no longer listed';
    }

    get kindsSummary(): string {
        return this.kindOptions.filter(o => (this.rule.kinds ?? []).includes(o.kind)).map(o => o.label).join(', ');
    }

    get intervalLabel(): string {
        return ARCHIVE_INTERVALS.find(i => i.value === this.rule.intervalHours)?.label
            ?? `Every ${this.rule.intervalHours} hours`;
    }

    get usersSummary(): string {
        const ids = this.rule.userIds;
        if (!ids) {
            return 'Everyone in the account';
        }
        const emails = ids.map(id => this.scope.users.find(u => u.id === id)?.email);
        if (emails.some(e => !e)) {
            // The account's users are not read (yet); an id means nothing to the reader.
            return ids.length === 1 ? '1 chosen user' : `${ids.length} chosen users`;
        }
        return emails.length <= 3 ? emails.join(', ') : `${emails.slice(0, 3).join(', ')} and ${emails.length - 3} more`;
    }

    get afterCopySummary(): string {
        switch (this.rule.afterCopy) {
            case 'TRASH': {
                // adopt() lists a saved delay outside the usual ones, under the same words.
                const when = this.trashDelays.find(d => d.value === this.rule.trashAfterDays)?.label;
                return when ? `Moved to ${this.provider.trashName}, ${when}` : `Moved to ${this.provider.trashName}`;
            }
            case 'DELETE':
                return `Deleted from ${this.provider.label} permanently`;
            default:
                return `Kept in ${this.provider.label}`;
        }
    }

    get destinationLabel(): string {
        return this.destinationBucket ? `${this.destinationBucket}/${this.destinationPrefix.trim()}` : 'your bucket';
    }

    get examplePath(): string {
        const user = this.company ? 'host@example.com/' : '';
        return `${this.destinationPrefix.trim()}${user}2026/11/2026-11-05 14.00 Weekly sync/${this.provider.exampleFile}`;
    }

    hasKind(kind: RecordingFileKind): boolean {
        return this.kinds.includes(kind);
    }

    toggleKind(kind: RecordingFileKind, on: boolean): void {
        if (this.kindsLocked) {
            return;
        }
        this.kinds = on
            ? this.provider.kinds.filter(k => k === kind || this.kinds.includes(k))
            : this.kinds.filter(k => k !== kind);
    }

    save(): void {
        if (!this.canSave) {
            return;
        }
        this.act(this.api.saveArchive(this.cid, this.settings()), 'Could not save the archive', rule => {
            const first = !this.rule;
            this.adopt(rule);
            this.editing = false;
            this.messages.showSuccess(first ? 'Automatic archive started' : 'Automatic archive saved');
        });
    }

    runNow(): void {
        if (this.busy || !this.rule) {
            return;
        }
        this.act(this.api.runArchive(this.cid), 'Could not start the archive',
            () => this.messages.showSuccess('The archive will run in a moment'));
    }

    askStop(): void {
        if (!this.busy && this.rule) {
            this.error = '';
            this.setConfirming('stop');
        }
    }

    stop(): void {
        if (this.busy || !this.rule) {
            return;
        }
        this.act(this.api.deleteArchive(this.cid), 'Could not remove the automation', () => {
            this.rule = null;
            this.editing = false;
            this.enabled = true;
            // The form opens to set one up again: from the removed rule's place, never its permanent delete.
            this.afterCopy = 'KEEP';
            this.loadBuckets(true);
            this.setConfirming(null);
            this.messages.showSuccess('Automation removed');
        });
    }

    close(): void {
        this.ref.close(this.rule);
    }

    private get cid(): string {
        return this.connection.connectionId;
    }

    private settings(): ArchiveSettings {
        return {
            destinationConnectionId: this.destinationConnectionId,
            destinationBucket: this.destinationBucket,
            destinationPrefix: this.destinationPrefix.trim(),
            kinds: this.kindsLocked ? [...this.provider.kinds] : [...this.kinds],
            userIds: this.company && !this.scope.everyone ? [...this.scope.userIds] : null,
            afterCopy: this.afterCopy,
            trashAfterDays: validDays(this.trashAfterDays) ? this.trashAfterDays : 0,
            intervalHours: this.intervalHours,
            archiveFrom: this.archiveFrom,
            enabled: this.rule?.enabled ?? true,
        };
    }

    private act<T>(request: Observable<T>, failure: string, done: (result: T) => void, failed?: () => void): void {
        this.busy = true;
        this.error = '';
        let result: T;
        this.subscriptions.add(request.subscribe({
            next: value => result = value,
            complete: () => {
                this.busy = false;
                done(result);
            },
            error: e => {
                this.busy = false;
                this.error = summarizeError(e, failure);
                failed?.();
            },
        }));
    }

    private adopt(rule: ArchiveRule): void {
        this.rule = rule;
        this.destinationConnectionId = rule.destinationConnectionId;
        this.destinationBucket = rule.destinationBucket;
        this.destinationPrefix = rule.destinationPrefix ?? '';
        this.kinds = this.provider.kinds.filter(k => (rule.kinds ?? []).includes(k));
        this.scope.everyone = !rule.userIds;
        this.scope.userIds = rule.userIds ?? [];
        this.afterCopy = rule.afterCopy;
        this.trashAfterDays = rule.trashAfterDays;
        this.trashDelays = TRASH_DELAYS.some(d => d.value === rule.trashAfterDays) || !validDays(rule.trashAfterDays)
            ? TRASH_DELAYS
            : [...TRASH_DELAYS, { value: rule.trashAfterDays, label: `${rule.trashAfterDays} days later` }]
                .sort((a, b) => a.value - b.value);
        this.intervalHours = rule.intervalHours;
        this.archiveFrom = (rule.archiveFrom ?? '').slice(0, 10);
        this.enabled = rule.enabled;
    }

    private loadUsers(): void {
        this.subscriptions.add(this.api.allUsers(this.cid).subscribe({
            next: users => this.scope.users = users,
            // The picker stays empty; "everyone" still saves.
            error: () => this.scope.users = [],
        }));
    }

    private loadScopePicker(): void {
        this.injector.get(COMPANY_RECORDINGS, null)?.loadArchiveScope().then(
            picker => this.scopePicker.set(picker),
            e => this.error = summarizeError(e, 'Could not load the choice of users'));
    }
}

/** A saved rule's settings, as a save sends them back. */
function settingsOf(rule: ArchiveRule): ArchiveSettings {
    return {
        destinationConnectionId: rule.destinationConnectionId, destinationBucket: rule.destinationBucket,
        destinationPrefix: rule.destinationPrefix, kinds: rule.kinds, userIds: rule.userIds,
        afterCopy: rule.afterCopy, trashAfterDays: rule.trashAfterDays, intervalHours: rule.intervalHours,
        archiveFrom: rule.archiveFrom, enabled: rule.enabled,
    };
}

/** A whole number of days the provider's trash can still hold; an emptied input is null and is not one. */
function validDays(days: number | null): boolean {
    return Number.isInteger(days) && days >= 0 && days <= 30;
}
