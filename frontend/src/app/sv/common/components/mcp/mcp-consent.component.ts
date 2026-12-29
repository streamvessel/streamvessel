import { Component, DestroyRef, OnInit, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { SelectModule } from 'primeng/select';
import { InputTextModule } from 'primeng/inputtext';
import { AuthService } from '../../../../service/auth.service';
import { FilePermission, McpAutomationPermission, McpTokenScope } from '../../service/dto/McpToken';
import { McpOAuthClient } from '../../service/dto/McpOAuthClient';
import { McpOAuthClientService } from '../../service/mcp/mcp-oauth-client.service';
import { ConsentNavigator } from '../../service/mcp/consent-navigator.service';
import { McpTrustedRedirectService } from '../../service/mcp/mcp-trusted-redirect.service';
import { consentFields, safeContinue, trustableHost } from '../../service/mcp/mcp-oauth-consent';
import {
    historyChoicesWithin, historyPermissions, KeyHistoryOption, offeredFilePermissions, onCurrentFile
} from '../../service/mcp/mcp-file-permissions';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { EXPIRY_PRESET_OPTIONS, ExpiryPreset, MAX_LIFETIME_DAYS, PRESET_DAYS } from '../../service/mcp/mcp-token-status';
import { McpPlacesComponent } from './mcp-places.component';
import { SuggestedPlaceService } from '../../service/mcp/suggested-place.service';
import { forkJoin, of, timeout } from 'rxjs';
import { McpAutomationsChoiceComponent } from './mcp-automations-choice.component';
import { McpFilePermissionsComponent } from './mcp-file-permissions.component';
import { McpHistoryChoiceComponent } from './mcp-history-choice.component';
import { HistoryAccess } from '../../../storage-manager/common/history-access';

export type ConsentView =
    /** `continue` passed the check; the page is leaving for the authorize endpoint. */
    | 'redirecting'
    /**
     * Nothing on this link can be acted on: a `continue` that is not the authorize endpoint (never
     * followed), incomplete consent parameters, no file permission on offer, or a client the server does not know.
     */
    | 'invalid'
    /**
     * The server refused to send anything to the app's address: it is not one every account may use,
     * and the signed-in user has not added it on the MCP page.
     */
    | 'untrusted'
    | 'loading'
    | 'load-failed'
    | 'ready'
    /** The form has gone; the browser is on its way to the client's callback. */
    | 'submitted';

/**
 * `/mcp/connect`, the web app's half of MCP OAuth sign-in. With `continue` it is the sign-in
 * hand-off: the route's guards have signed the user in, and the page returns them to the authorize
 * request that sent them here. With `client_id`, `scope` and `state` it is the consent screen.
 */
@Component({
    selector: 'app-mcp-consent',
    imports: [
        DatePipe, FormsModule, ReactiveFormsModule, RouterLink, ButtonModule, SelectModule, InputTextModule,
        McpPlacesComponent, McpAutomationsChoiceComponent, McpFilePermissionsComponent, McpHistoryChoiceComponent
    ],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './mcp-consent.component.html',
    styles: [`
        .consent-suggested {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 0.4rem;
            margin: 0 0 0.5rem;
            color: var(--text-color-secondary);
            font-size: 0.875rem;
        }
        .consent-suggested b { color: var(--text-color); }
        .consent-link {
            padding: 0;
            border: 0;
            background: none;
            color: var(--p-link-color);
            font: inherit;
            text-decoration: underline;
            cursor: pointer;
        }
        .consent-footer {
            position: sticky;
            bottom: 0;
            z-index: 1;
            display: flex;
            justify-content: flex-end;
            gap: 0.5rem;
            margin: 1rem -2rem -2rem;
            padding: 0.75rem 2rem;
            border-top: 1px solid var(--surface-border);
            background: var(--p-content-background);
            border-radius: 0 0 var(--border-radius) var(--border-radius);
        }
        @media (max-width: 575.98px) {
            .consent-footer { margin: 1rem -1rem -1rem; padding: 0.75rem 1rem; }
        }
    `]
})
export class McpConsentComponent implements OnInit {

    readonly expiryPresets = EXPIRY_PRESET_OPTIONS;
    readonly maxDays = MAX_LIFETIME_DAYS;
    readonly automationsOn = inject(ServerFeatures).shown('automations');

    view: ConsentView = 'loading';
    /** The address the server refused, and its host; set only for the 'untrusted' view. */
    untrustedUri: string | null = null;
    untrustedHost: string | null = null;
    /** What the user typed to confirm the host. Adding needs it to match: a click alone never trusts. */
    typedHost = '';
    trusting = false;
    /** Added, but there is no request to repeat: the user starts again from the app. */
    addedNoRetry = false;
    trustError: string | null = null;
    client: McpOAuthClient | null = null;
    email: string | null = null;
    /** The permissions the app asked for, which is the most the user can grant it. */
    offeredPermissions: FilePermission[] = [];
    /** The four on the current file among them, which the permission picker shows. */
    offeredOnCurrentFile: FilePermission[] = [];
    /** The History choices the app's request allows; the control shows only when it asked for history. */
    historyOptions: KeyHistoryOption[] = [];
    /** The place the explorer suggested in the last 15 minutes (the share dialog's AI apps panel).
     *  The form opens on "Only these" with it, and it is forgotten once the form is sent. */
    suggestedPlace: McpTokenScope | null = null;
    /** Whether a suggestion was read, so it is cleared even after the user dropped it from the form. */
    private suggestionRead = false;

    /** Rendered only once the client has loaded, so absent until the form is. */
    @ViewChild(McpPlacesComponent) placesField?: McpPlacesComponent;

    private clientId = '';
    private state = '';
    /** The refused authorize request, once checked like `continue`; null when there is none to repeat. */
    private retryTarget: string | null = null;
    private readonly destroyRef = inject(DestroyRef);

    form = this.formBuilder.nonNullable.group({
        // Starts at what the app asked for: the user can only narrow it.
        filePermissions: [[] as FilePermission[]],
        // Unticked even when the app asked for it: history reaches what a delete left behind.
        history: ['NONE' as HistoryAccess],
        expiryPreset: ['90d' as ExpiryPreset],
        automations: ['NONE' as McpAutomationPermission],
        // the server clamps expires_in_days to 1..365; refusing here sends what the user will get.
        customDays: [null as number | null, [
            Validators.required, Validators.min(1), Validators.max(MAX_LIFETIME_DAYS), Validators.pattern(/^\d+$/)
        ]]
    });

    constructor(private formBuilder: FormBuilder,
                private route: ActivatedRoute,
                private clients: McpOAuthClientService,
                private navigator: ConsentNavigator,
                private auth: AuthService,
                private trustedRedirects: McpTrustedRedirectService,
                private suggested: SuggestedPlaceService) {
    }

    get isCustom(): boolean { return this.form.controls.expiryPreset.value === 'custom'; }

    ngOnInit(): void {
        const params = this.route.snapshot.queryParamMap;
        if (params.has('continue')) {
            this.handOff(params.get('continue'));
            return;
        }
        if (params.has('untrusted_redirect_uri')) {
            this.watchEmail();
            this.showUntrusted(params.get('untrusted_redirect_uri'), params.get('retry'));
            return;
        }
        const clientId = params.get('client_id');
        const state = params.get('state');
        this.offeredPermissions = offeredFilePermissions(params.get('scope'));
        if (!clientId || !state || !this.offeredPermissions.length) {
            this.view = 'invalid';
            return;
        }
        this.clientId = clientId;
        this.state = state;
        this.offeredOnCurrentFile = onCurrentFile(this.offeredPermissions);
        this.historyOptions = historyChoicesWithin(this.offeredPermissions);
        this.form.controls.filePermissions.setValue([...this.offeredOnCurrentFile]);

        this.watchEmail();
        this.loadClient();
    }

    loadClient(): void {
        this.view = 'loading';
        // Read beside the client, so the places field opens on it rather than changing under the user.
        const suggestion$ = this.suggestionRead ? of(this.suggestedPlace) : this.suggested.read();
        forkJoin([this.clients.get(this.clientId, this.state), suggestion$])
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: ([client, suggestion]) => {
                    this.client = client;
                    this.suggestedPlace = suggestion;
                    this.suggestionRead = this.suggestionRead || !!suggestion;
                    this.view = 'ready';
                },
                error: error => this.view = error?.status === 404 ? 'invalid' : 'load-failed'
            });
    }

    approve(): void {
        if (this.view !== 'ready') return;
        const customDays = this.form.controls.customDays;
        // Its validators always run; only a custom expiry reads it.
        if (this.isCustom && customDays.invalid) {
            customDays.markAsTouched();
            return;
        }
        const kept = [
            ...this.form.controls.filePermissions.value, ...historyPermissions(this.form.controls.history.value)
        ];
        // The picker shows the empty set's refusal; nothing outside the offer is ever sent.
        if (!kept.length || kept.some(permission => !this.offeredPermissions.includes(permission))) return;
        // Null while a row would be refused, which the field then shows.
        const connectionScopes = this.placesField?.scopesForRequest();
        if (!connectionScopes) return;
        this.submit(kept, connectionScopes);
    }

    deny(): void {
        if (this.view === 'submitted') return;
        this.submit(null);
    }

    /** The user drops the suggestion: the form goes back to every connection, and the hint is gone. */
    clearSuggestion(): void {
        this.suggestedPlace = null;
        this.placesField?.reset();
        this.suggested.clear().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    }

    /** Shown only when the app asked for history, so there is more than No history to choose. */
    get historyShown(): boolean {
        return this.historyOptions.length > 1;
    }

    get suggestionShown(): boolean {
        return !!this.suggestedPlace && !this.placesField?.initialPlaceUnavailable;
    }

    get suggestionLabel(): string {
        const place = this.suggestedPlace;
        if (!place) return '';
        if (!place.bucket) return 'A whole connection';
        return place.keyPrefix ? `${place.bucket} › ${place.keyPrefix}` : place.bucket;
    }

    private submit(filePermissions: FilePermission[] | null, connectionScopes: McpTokenScope[] = []): void {
        if (!this.suggestionRead) {
            this.post(filePermissions, connectionScopes);
            return;
        }
        // Used once: the hint must not narrow the next sign-in too. The form waits for the clear
        // a moment at most, since leaving the page would cut the request off.
        this.view = 'submitted';
        this.suggested.clear().pipe(timeout({ first: 2000, with: () => of(undefined) }))
            .subscribe(() => this.post(filePermissions, connectionScopes));
    }

    private post(filePermissions: FilePermission[] | null, connectionScopes: McpTokenScope[]): void {
        const { expiryPreset, customDays, automations } = this.form.getRawValue();
        const days = expiryPreset === 'custom' ? customDays : PRESET_DAYS[expiryPreset];
        this.navigator.post(consentFields({
            clientId: this.clientId,
            state: this.state,
            filePermissions,
            expiresInDays: filePermissions ? days : undefined,
            connectionScopes,
            // As the token dialog does: a choice the page never showed is never sent.
            automations: this.automationsOn ? automations : undefined
        }));
        this.view = 'submitted';
    }

    get typedHostMatches(): boolean {
        return !!this.untrustedHost && this.typedHost.trim().toLowerCase() === this.untrustedHost.toLowerCase();
    }

    /**
     * Adds the refused address to the user's trusted list, then repeats the authorize request, which
     * now reaches the consent screen. Only once the user has typed the host.
     */
    trustAndContinue(): void {
        if (!this.typedHostMatches || this.trusting) return;
        this.trusting = true;
        this.trustError = null;
        this.trustedRedirects.add(this.untrustedUri)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: () => {
                    if (this.retryTarget) {
                        this.view = 'redirecting';
                        this.navigator.assign(this.retryTarget);
                    } else {
                        this.trusting = false;
                        this.addedNoRetry = true;
                    }
                },
                error: error => {
                    this.trusting = false;
                    this.trustError = McpTrustedRedirectService.refusal(error);
                }
            });
    }

    /** Shown as text only. The page never links to or follows the address. */
    private showUntrusted(value: string | null, retry: string | null): void {
        const host = value ? trustableHost(value) : null;
        if (!host) {
            this.view = 'invalid';
            return;
        }
        this.untrustedUri = value;
        this.untrustedHost = host;
        this.retryTarget = safeContinue(retry);
        this.view = 'untrusted';
    }

    private watchEmail(): void {
        this.auth.signedInEmail$
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(email => this.email = email);
    }

    private handOff(value: string | null): void {
        const target = safeContinue(value);
        if (!target) {
            this.view = 'invalid';
            return;
        }
        this.view = 'redirecting';
        this.navigator.assign(target);
    }
}
