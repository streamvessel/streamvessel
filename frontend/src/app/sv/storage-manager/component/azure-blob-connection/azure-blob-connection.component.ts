import { AfterViewChecked, ChangeDetectionStrategy, Component, ElementRef, HostListener, ViewChild } from '@angular/core';
import { firstValueFrom, map, Observable, tap } from 'rxjs';
import { MessageService } from 'primeng/api';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { AzureBlobAuth, AzureBlobConnection } from '../../service/dto/connection';
import { AzureBlobClientService, AzureCredentials } from '../../connectors/azure/azure-blob-client.service';
import { AzureBlobConnectionService, AzureBlobFields } from '../../connectors/azure/azure-connection.service';
import { AzureAccountConnectionService, AzureAccountFields } from '../../connectors/azure/azure-account-connection.service';
import { AzureSecretStore } from '../../connectors/azure/azure-secret.store';
import {
    assertSecureEndpoint, azureHost, azureOrigins, defaultEndpoint, isAccountName,
    isContainerName, normaliseEndpoint,
} from '../../connectors/azure/azure-endpoint';
import { describeSasAccess, describeSasExpiry, normaliseSas, parseSasUrl, SasSummary, summariseSas } from '../../connectors/azure/azure-sas';
import { isAccountKey } from '../../connectors/azure/azure-shared-key';
import { AzureBlobError } from '../../connectors/azure/azure-errors';
import { HostAccessService } from '../../service/host-access.service';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { DialogGrants } from '../../common/dialog-grants';
import { errorFacts } from '../../common/storage-error-facts';
import { summarizeCorsOutcomes } from '../s3-connection/cors-status-display';
import { AnalyticsService } from '../../../../service/analytics.service';
import { isUserFacing, userFacing } from '../../../../service/user-facing-error';
import { HostGrantDeniedError } from '../../../../service/client-token';

/** A pasted SAS token in plain words: what it allows, where, until when, and what will not work. */
export interface SasView {
    tone: 'ok' | 'warn' | 'danger';
    headline: string;
    abilities: { label: string; allowed: boolean }[];
    problem: string;
}

/**
 * Connects or edits an Azure Blob Storage account, on this device or on the user's account
 * (`data.place`). On the account the backend tests and stores it: no request goes from here to Azure,
 * so no host grant is asked for. Save needs a Test that passed, and nothing is written before it.
 */
@Component({
    selector: 'app-azure-blob-connection',
    templateUrl: './azure-blob-connection.component.html',
    styleUrls: ['./azure-blob-connection.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class AzureBlobConnectionComponent implements AfterViewChecked {

    readonly authOptions = [
        { label: 'SAS token', value: 'sas' as AzureBlobAuth },
        { label: 'Account key', value: 'key' as AzureBlobAuth },
    ];

    connectionName = '';
    accountName = '';
    auth: AzureBlobAuth = 'sas';
    secret = '';
    container = '';
    /** Blank means the public cloud's `https://<account>.blob.core.windows.net`. */
    endpoint = '';
    showAdvanced = false;

    /** Account only: let the backend add the app's CORS rule. Asked with a key; a SAS cannot set one. */
    corsAllowed = true;

    busy = false;
    /** With `busy`: Save is running, not Test. */
    saving = false;
    tested = false;
    error = '';
    testedNote = '';

    readonly editing: AzureBlobConnection | null = null;
    readonly onAccount: boolean;
    private readonly grants: DialogGrants | null;

    /** The fields, the one part that scrolls: see `markScroll`. */
    @ViewChild('scroller') private scroller?: ElementRef<HTMLElement>;
    private viewOf = '';
    private view: SasView | null = null;

    constructor(private client: AzureBlobClientService,
                private connections: AzureBlobConnectionService,
                private account: AzureAccountConnectionService,
                private secrets: AzureSecretStore,
                private hostAccess: HostAccessService,
                private messages: MessageService,
                private analytics: AnalyticsService,
                private ref: DynamicDialogRef,
                config: DynamicDialogConfig) {
        this.grants = config?.data?.grants ?? null;
        this.onAccount = config?.data?.place === ConnectionTypeEnum.cloud;
        const existing = config?.data?.connection as AzureBlobConnection | undefined;
        if (!existing) {
            return;
        }
        this.editing = existing;
        this.connectionName = existing.connectionName ?? '';
        this.accountName = existing.accountName ?? '';
        this.auth = existing.auth ?? 'sas';
        this.container = existing.container ?? '';
        this.corsAllowed = existing.corsAllowed ?? true;
        const endpoint = normaliseEndpoint(existing.endpoint ?? '');
        this.endpoint = endpoint === defaultEndpoint(this.accountName) ? '' : endpoint;
        this.showAdvanced = !!this.endpoint;
    }

    get effectiveEndpoint(): string {
        return normaliseEndpoint(this.endpoint) || (this.accountName.trim() ? defaultEndpoint(this.accountName) : '');
    }

    /** What the pasted SAS says about itself; undefined for a key, and for what is no token. */
    private get sasSummary(): SasSummary | undefined {
        if (this.auth !== 'sas') {
            return undefined;
        }
        try {
            return summariseSas(normaliseSas(this.secret));
        } catch {
            return undefined;
        }
    }

    /** Null until the box holds a token. One object per token, so the template does not redraw it. */
    get sasView(): SasView | null {
        const of = `${this.auth} ${this.secret}`;
        if (of !== this.viewOf) {
            this.viewOf = of;
            const summary = this.sasSummary;
            this.view = summary ? sasView(summary) : null;
        }
        return this.view;
    }

    ngAfterViewChecked(): void {
        this.markScroll();
    }

    /** Marks the dialog where fields lie beyond an edge, so it shows that they scroll. */
    @HostListener('window:resize')
    markScroll(): void {
        const el = this.scroller?.nativeElement;
        if (!el) {
            return;
        }
        const frame = el.parentElement!.classList;
        frame.toggle('more-above', el.scrollTop > 1);
        frame.toggle('more-below', el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    }

    get secretPlaceholder(): string {
        if (this.keepsStoredSecret) {
            return 'Paste a new one to replace it';
        }
        return this.auth === 'sas' ? 'Paste a SAS token or a whole SAS URL' : 'Paste the account key';
    }

    /** A container SAS lists no containers, so it needs the container named. */
    get containerRequired(): boolean {
        return this.sasSummary?.scope === 'container';
    }

    changed(): void {
        this.tested = false;
        this.testedNote = '';
        this.error = '';
    }

    authChanged(auth: AzureBlobAuth): void {
        this.auth = auth;
        this.secret = '';
        this.changed();
    }

    /** A whole SAS URL fills in the account, the endpoint and the container it names. */
    secretChanged(value: string): void {
        this.secret = value ?? '';
        this.changed();
        if (this.auth !== 'sas') {
            return;
        }
        const pasted = parseSasUrl(this.secret);
        if (!pasted) {
            return;
        }
        this.secret = pasted.sas;
        const sameAccount = !pasted.accountName || pasted.accountName === this.accountName.trim();
        if (pasted.accountName) {
            this.accountName = pasted.accountName;
        }
        // Always the address the token came with: one left from before would be sent another account's.
        this.endpoint = pasted.endpoint === defaultEndpoint(this.accountName) ? '' : pasted.endpoint ?? '';
        this.showAdvanced ||= !!this.endpoint;
        this.container = pasted.container ?? (sameAccount ? this.container : '');
        if (!this.connectionName) {
            this.connectionName = pasted.container ? `${this.accountName}/${pasted.container}` : this.accountName;
        }
    }

    complete(): boolean {
        const filled = !!(this.connectionName.trim() && this.accountName.trim());
        const container = this.container.trim();
        return filled && (this.keepsStoredSecret || !!this.secret.trim())
            && (!this.containerRequired || !!container);
    }

    /**
     * Whether a blank box means the stored secret: only for the account, endpoint and kind of secret it
     * was saved with, or it would go to another address. The backend does not say which kind it holds,
     * so there the kind is not compared.
     */
    get keepsStoredSecret(): boolean {
        return !!this.editing && (this.onAccount || this.auth === this.editing.auth)
            && this.effectiveEndpoint === normaliseEndpoint(this.editing.endpoint)
            && this.accountName.trim() === this.editing.accountName;
    }

    async test(): Promise<void> {
        if (this.busy || !this.complete()) return;
        this.busy = true;
        this.changed();
        try {
            if (this.onAccount) {
                await this.testOnAccount();
                return;
            }
            const credentials = await this.candidate();
            if (!await this.grant(credentials.endpoint)) {
                return;
            }
            const container = this.container.trim();
            if (container) {
                await this.client.sendWith(credentials, {
                    method: 'GET', container,
                    query: { restype: 'container', comp: 'list', maxresults: '1' },
                });
                this.testedNote = `Connected. The container ${container} answered.`;
            } else {
                await this.client.sendWith(credentials, { method: 'GET', query: { comp: 'list', maxresults: '1' } });
                this.testedNote = 'Connected. The account lists its containers.';
            }
            this.tested = true;
        } catch (e) {
            this.error = this.onAccount ? describeAccount(e) : describe(e);
        } finally {
            this.busy = false;
        }
    }

    save(): void {
        if (this.busy || !this.tested || !this.complete()) return;
        this.busy = this.saving = true;
        this.error = '';
        this.grants?.keep();
        const saved$ = this.onAccount ? this.saveOnAccount()
            : this.editing ? this.connections.update(this.editing, this.fields())
                : this.connections.create(this.fields());
        saved$.subscribe({
            next: id => {
                this.busy = this.saving = false;
                this.track();
                // Truthy even where an older backend names no id: the page reads it as "saved".
                this.ref.close(id || true);
            },
            error: e => {
                this.busy = this.saving = false;
                this.error = this.onAccount ? describeAccount(e) : 'Could not save the connection.';
            },
        });
    }

    private fields(): AzureBlobFields {
        return {
            connectionName: this.connectionName,
            accountName: this.accountName,
            endpoint: this.effectiveEndpoint,
            container: this.container,
            auth: this.auth,
            secret: this.secret.trim() ? this.normalisedSecret() : undefined,
        };
    }

    private accountFields(): AzureAccountFields {
        return { ...this.fields(), corsAllowed: this.corsAllowed };
    }

    private async testOnAccount(): Promise<void> {
        this.assertFields();
        const result = await firstValueFrom(this.account.test(this.accountFields(), this.editing));
        this.testedNote = result.mode === 'scoped'
            ? `Connected. The container ${result.bucket} answered.`
            : 'Connected. The account lists its containers.';
        this.tested = true;
    }

    private saveOnAccount(): Observable<string | undefined> {
        const fields = this.accountFields();
        const saved$ = this.editing
            ? this.account.update(this.editing, fields).pipe(
                map(corsOutcomes => ({ corsOutcomes, connectionId: this.editing!.connectionId })))
            : this.account.create(fields);
        return saved$.pipe(
            // The connection is saved either way: a refused CORS rule is only told.
            tap(({ corsOutcomes }) => summarizeCorsOutcomes(corsOutcomes)
                .filter(toast => toast.severity === 'error')
                .forEach(toast => this.messages.add(toast))),
            map(({ connectionId }) => connectionId));
    }

    private track(): void {
        const place = this.onAccount ? ConnectionTypeEnum.cloud : ConnectionTypeEnum.local;
        const scoped = !!this.container.trim();
        if (this.editing) {
            this.analytics.trackConnectionUpdate(place, scoped, undefined, 'azure');
        } else {
            this.analytics.trackConnectionCreate(place, undefined, scoped, undefined, 'azure');
        }
    }

    cancel(): void {
        this.ref.close();
    }

    /** Everything Test needs, checked before any grant is asked for or any request goes out. */
    private async candidate(): Promise<AzureCredentials> {
        const { accountName, endpoint } = this.assertFields();
        const secret = this.secret.trim()
            ? this.normalisedSecret()
            : (await this.secrets.get(this.editing!.connectionId))?.value ?? '';
        return { accountName, endpoint, auth: this.auth, secret };
    }

    private assertFields(): { accountName: string; endpoint: string } {
        const accountName = this.accountName.trim();
        if (!isAccountName(accountName)) {
            throw formError('A storage account name is 3 to 24 lowercase letters and digits.');
        }
        const container = this.container.trim();
        if (container && !isContainerName(container)) {
            throw formError('A container name is 3 to 63 lowercase letters, digits and hyphens.');
        }
        const endpoint = this.effectiveEndpoint;
        assertSecureEndpoint(endpoint);
        return { accountName, endpoint };
    }

    private normalisedSecret(): string {
        if (this.auth === 'sas') {
            return normaliseSas(this.secret);
        }
        const key = this.secret.trim();
        if (!isAccountKey(key)) {
            throw formError('That does not look like an account key: it is a long base64 string ending in ==.');
        }
        return key;
    }

    private async grant(endpoint: string): Promise<boolean> {
        const host = azureHost(endpoint);
        const origins = azureOrigins(endpoint);
        const had = !this.grants || await this.hostAccess.originsGranted(origins);
        const granted = await this.hostAccess.ensureOrigins(
            host, origins, `Stream Vessel needs permission to reach ${host} to test this connection.`);
        if (!granted) {
            this.error = `Permission to reach ${host} was declined.`;
        } else if (!had) {
            this.grants?.add(origins);
        }
        return granted;
    }
}

function sasView(summary: SasSummary): SasView {
    const { label, problem } = describeSasAccess(summary);
    const expiry = describeSasExpiry(summary.expires);
    const reach = summary.scope === 'container' ? 'One container' : summary.scope === 'account' ? 'Whole account' : '';
    const access = summary.access;
    const expired = expiry.state === 'expired';
    return {
        tone: expired ? 'danger' : problem || expiry.state === 'soon' ? 'warn' : 'ok',
        headline: [label, reach, expiry.text].filter(Boolean).join(' · '),
        abilities: access ? [
            { label: 'List', allowed: access.list },
            { label: 'Read', allowed: access.read },
            { label: 'Write', allowed: access.write },
            { label: 'Delete', allowed: access.delete },
        ] : [],
        problem: expired ? 'This token has expired. Create a new one in Azure.' : problem,
    };
}

function formError(message: string): Error {
    return userFacing(new Error(message));
}

function describe(error: unknown): string {
    if (error instanceof HostGrantDeniedError) {
        return `Permission to reach ${error.host} was declined.`;
    }
    if (isUserFacing(error)) {
        return (error as Error).message;
    }
    const status = (error as AzureBlobError)?.status;
    if (status === 404) {
        return 'Azure has no such container in this account.';
    }
    if (status) {
        return (error as Error).message;
    }
    return 'Could not reach that storage account. Check the account name and try again.';
}

const REFUSED_SECRET = 'Azure did not accept the SAS token or account key. It may have expired or been regenerated.';

function describeAccount(error: unknown): string {
    if (isUserFacing(error)) {
        return (error as Error).message;
    }
    const { code, field, status, message, responseStatus } = errorFacts(error);
    switch (code) {
        case 'SignatureDoesNotMatch': return REFUSED_SECRET;
        case 'SecretRequired': return 'Paste the SAS token or account key again. The stored one is for the account '
            + 'and endpoint it was saved with.';
        case 'UnknownHost': return 'There is no storage account at that address. Check the account name, and the '
            + 'endpoint if you typed one.';
    }
    switch (field) {
        case 'accessKey': return 'A storage account name is 3 to 24 lowercase letters and digits.';
        case 'secretKey': return 'That is neither a SAS token nor an account key.';
        case 'serviceEndpoint': return 'Our server cannot reach that endpoint. A connection in your account needs a '
            + 'public https:// address. Save one for Azurite or a private network on a device instead.';
    }
    if (code === 'NoSuchBucket' || code === 'ContainerNotFound' || status === 404) {
        return 'Azure has no such container in this account.';
    }
    if (message) {
        return message;
    }
    return responseStatus === 0
        ? 'Could not reach the Stream Vessel server. Check your connection and try again.'
        : 'Could not connect to that storage account. Check the account name and the token or key.';
}
