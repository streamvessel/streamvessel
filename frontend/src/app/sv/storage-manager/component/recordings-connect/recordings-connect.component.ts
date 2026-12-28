import { Component, Injector, OnDestroy, OnInit, signal, ChangeDetectionStrategy } from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Subscription } from 'rxjs';
import { RecordingGrantKind, RecordingsConnection, RecordingsConnectorId } from '../../service/dto/connection';
import { RecordingsApiService } from '../../connectors/recordings/recordings-api';
import {
    PreparedAuthorization, RecordingsAuthorizationDeclined, RecordingsAuthService, usable,
} from '../../connectors/recordings/recordings-auth';
import { COMPANY_RECORDINGS, CompanyRecordings } from '../../../../extension-points/company-recordings';
import { recordingsProvider, RecordingsProvider } from '../recordings-provider';

export type RecordingsConnectState = 'loading' | 'unreachable' | 'unconfigured' | 'companyOff' | 'form' | 'connected';

/**
 * Which provider to connect (Zoom when absent), and a connection to sign in again: empty when the
 * dialog is making a new one. The dialog serves every recordings provider, Webex as well as Zoom.
 */
export interface RecordingsConnectData {
    connector?: RecordingsConnectorId;
    connectionId?: string;
    connectionName?: string;
    grantKind?: RecordingGrantKind;
}

/** What the dialog closes with once a connection is saved; nothing when it was cancelled. */
export interface RecordingsConnectResult {
    connection: RecordingsConnection;
    /** The user asked to set up automatic archiving next. */
    archive: boolean;
}

interface KindOption {
    kind: RecordingGrantKind;
    label: string;
    detail: string;
}

/** The kinds this build can offer: the company one only with the code for it. */
function kindOptions(provider: RecordingsProvider, company: CompanyRecordings | null): KindOption[] {
    return [
        { kind: 'personal', label: 'My recordings', detail: provider.personalDetail },
        ...(company ? [{
            kind: 'company' as const, label: 'Everyone\'s recordings in my company',
            detail: company.detail[provider.connector],
        }] : []),
    ];
}

@Component({
    selector: 'app-recordings-connect',
    templateUrl: './recordings-connect.component.html',
    styleUrls: ['./recordings-connect.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class RecordingsConnectComponent implements OnInit, OnDestroy {

    readonly provider: RecordingsProvider;
    readonly existingId?: string;
    readonly existingName?: string;
    private readonly existingKind?: RecordingGrantKind;
    private readonly api: RecordingsApiService;
    private readonly auth: RecordingsAuthService;
    private readonly company: CompanyRecordings | null;

    // Signals, so the dialog redraws on whichever answer sets them, in Angular's zone or out of it.
    readonly state = signal<RecordingsConnectState>('loading');
    readonly kinds = signal<KindOption[]>([]);
    readonly busy = signal(false);
    readonly error = signal('');
    readonly saved = signal<RecordingsConnection | undefined>(undefined);
    kind: RecordingGrantKind = 'personal';
    connectionName: string;

    private readonly flow = new Subscription();
    private prepared?: PreparedAuthorization;
    private preparing?: Subscription;

    constructor(injector: Injector,
                private ref: DynamicDialogRef,
                config: DynamicDialogConfig) {
        const data = (config.data ?? {}) as RecordingsConnectData;
        this.provider = recordingsProvider(data.connector);
        this.api = injector.get(this.provider.api);
        this.auth = injector.get(this.provider.auth);
        this.company = injector.get(COMPANY_RECORDINGS, null);
        this.connectionName = this.provider.label;
        this.existingId = data.connectionId;
        this.existingName = data.connectionName;
        this.existingKind = data.grantKind;
    }

    ngOnInit(): void {
        this.loadAvailability();
    }

    ngOnDestroy(): void {
        this.flow.unsubscribe();
    }

    loadAvailability(): void {
        this.state.set('loading');
        this.flow.add(this.api.availability().subscribe({
            next: available => {
                const kinds = kindOptions(this.provider, this.company).filter(option => available[option.kind]);
                this.kinds.set(kinds);
                if (kinds.length === 0) {
                    this.state.set('unconfigured');
                    return;
                }
                // A connection signs in again only as the kind it was made with.
                if (this.existingKind === 'company' && !kinds.some(o => o.kind === 'company')) {
                    this.state.set('companyOff');
                    return;
                }
                this.kind = kinds.some(o => o.kind === this.existingKind) ? this.existingKind : kinds[0].kind;
                this.state.set('form');
                this.prepare();
            },
            error: () => this.state.set('unreachable'),
        }));
    }

    /** Ahead of the click, so it opens the popup at once (`RecordingsAuthService.prepare`). A failure is
     *  silent: the click then does both steps. */
    prepare(): void {
        this.preparing?.unsubscribe();
        this.prepared = undefined;
        this.preparing = this.auth.prepare(this.kind, this.existingId).subscribe({
            next: authorization => this.prepared = authorization,
            error: () => this.prepared = undefined,
        });
        this.flow.add(this.preparing);
    }

    // Subscribed from the click: the web build opens the provider's sign-in in a popup.
    connect(): void {
        if (this.busy() || (!this.existingId && !this.connectionName.trim())) {
            return;
        }
        this.busy.set(true);
        this.error.set('');
        const name = this.existingId ? undefined : this.connectionName.trim();
        const prepared = this.prepared;
        // Each state completes one sign-in; the next attempt needs its own.
        this.prepared = undefined;
        const signIn$ = usable(prepared, this.kind, this.existingId)
            ? this.auth.signIn(prepared, name)
            : this.auth.connect(this.kind, name, this.existingId);
        this.flow.add(signIn$.subscribe({
            next: connection => {
                this.busy.set(false);
                if (this.existingId) {
                    this.ref.close({ connection, archive: false } satisfies RecordingsConnectResult);
                    return;
                }
                this.saved.set(connection);
                this.state.set('connected');
            },
            error: e => {
                this.busy.set(false);
                const label = this.provider.label;
                this.error.set(e instanceof RecordingsAuthorizationDeclined
                    ? `${label} did not authorize the connection. Nothing was saved.`
                    : `Signing in to ${label} did not finish. Nothing was saved; you can try again.`);
                this.prepare();
            },
        }));
    }

    finish(archive: boolean): void {
        this.ref.close({ connection: this.saved(), archive } satisfies RecordingsConnectResult);
    }

    cancel(): void {
        this.ref.close();
    }
}
