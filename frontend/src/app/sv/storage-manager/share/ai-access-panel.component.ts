import {
    ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Input, OnChanges, OnDestroy, OnInit, inject,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { DynamicDialogRef } from 'primeng/dynamicdialog';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PrimeTemplate } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { SelectModule } from 'primeng/select';
import { SelectButtonModule } from 'primeng/selectbutton';
import { InputTextModule } from 'primeng/inputtext';
import { DatePickerModule } from 'primeng/datepicker';
import { McpConnectKitComponent } from '../../common/components/mcp/mcp-connect-kit.component';
import { McpTokenService } from '../../common/service/mcp/mcp-token.service';
import { SuggestedPlaceService } from '../../common/service/mcp/suggested-place.service';
import { McpToken } from '../../common/service/dto/McpToken';
import { CreatedMcpToken } from '../../common/service/dto/CreatedMcpToken';
import { accessPhrase } from '../../common/access-names';
import {
    accessNameOf, accessWithHistoryOf, FILE_PERMISSION_PRESETS, historyClauseOf, FilePermissionPreset, FilePermissionPresetId, shareLevelNeeded,
} from '../../common/service/mcp/mcp-file-permissions';
import {
    customExpiryDefault, customExpiryError, EXPIRY_PRESET_OPTIONS, ExpiryPreset, expiryFromPreset, maxExpiryDate,
    minExpiryDate,
} from '../../common/service/mcp/mcp-token-status';
import { sharedFloor } from '../../common/service/mcp/mcp-token-scope';
import { DEFAULT_MCP_CLIENT, MCP_CLIENTS, McpClient, McpClientId, mcpClient } from '../../common/service/mcp/mcp-clients';
import { SharedScope } from '../service/dto/connection-share';
import {
    AiPlace, AiPlaceKind, aiAppsHere, aiPlaceKind, aiPlaceLabel, aiScopeOf, defaultKeyName, MAX_KEY_NAME_LENGTH,
    tokensToExtend,
} from './ai-place';
import { aiSharedLimit, aiSharedWarning, levelAllowed } from './ai-shared-warning';
import { UncopiedKeyHolder, UncopiedKeyService } from './uncopied-key.service';
import { AiKeyCreatedComponent } from './ai-key-created.component';
import { AiAppsHereComponent } from './ai-apps-here.component';

/** What the panel knows of the connection, read by the dialog. */
export interface AiPanelConnection {
    connectionName?: string;
    owned?: boolean;
    ownerEmail?: string;
    /** The grants a connection shared with you holds, place by place. */
    scopes?: SharedScope[];
    /** Without per-grant scopes, the connection's one level. */
    permission?: SharedScope['permission'];
}

const PRESET_SENTENCES: Record<FilePermissionPresetId, string> = {
    'read-only': 'Lists and opens files, and makes download links. It can’t change anything.',
    'read-and-write': 'Also adds new files. It never replaces a file that’s already there.',
    'full': 'Also replaces and deletes. Nothing it deletes can be undone.',
    'write-only': 'Adds new files and nothing else: it can’t even list the folder.',
};

/** An existing key or app, as its picker row shows it. */
interface ExtendOption {
    label: string;
    value: string;
    name: string;
    kind: string;
    detail: string;
}

interface PresetOption {
    label: string;
    value: FilePermissionPresetId;
    disabled: boolean;
}

interface AppGroup {
    label: string;
    items: McpClient[];
}

type Step = 'form' | 'created';
type Through = 'new' | 'existing';

/**
 * The AI apps way of the Share dialog: gives one app one folder, bucket or connection. An app that
 * uses a key gets a new key limited to the place, or an existing key or app the place added to
 * (v2); an app that signs in by itself gets the place suggested to its sign-in screen. The created key
 * shows in `AiKeyCreatedComponent`, the keys and apps that reach the place in `AiAppsHereComponent`.
 *
 * Holds the created key until it is copied: `leave` is how the dialog asks before anything that
 * would lose it.
 */
@Component({
    selector: 'app-ai-access-panel',
    imports: [
        DatePipe, FormsModule, ButtonModule, SelectModule, SelectButtonModule, InputTextModule, DatePickerModule,
        PrimeTemplate, McpConnectKitComponent, AiKeyCreatedComponent, AiAppsHereComponent,
    ],
    templateUrl: './ai-access-panel.component.html',
    styleUrls: ['./ai-access-panel.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
})
export class AiAccessPanelComponent implements OnInit, OnChanges, OnDestroy, UncopiedKeyHolder {

    private readonly tokens = inject(McpTokenService);
    private readonly suggested = inject(SuggestedPlaceService);
    private readonly router = inject(Router);
    private readonly uncopied = inject(UncopiedKeyService);
    private readonly destroyRef = inject(DestroyRef);

    @Input({ required: true }) place!: AiPlace;
    @Input() connection?: AiPanelConnection;

    private readonly host = inject(ElementRef<HTMLElement>);
    private readonly dialogRef = inject(DynamicDialogRef, { optional: true });

    readonly appGroups: AppGroup[] = [
        { label: 'Signs in by itself', items: MCP_CLIENTS.filter(c => c.method === 'oauth') },
        { label: 'Uses a key', items: MCP_CLIENTS.filter(c => c.method !== 'oauth') },
    ];
    /** The presets, with those a connection shared with you can never honour here turned off. */
    presets: PresetOption[] = this.presetOptions();
    readonly presetSentences = PRESET_SENTENCES;
    readonly expiryOptions = EXPIRY_PRESET_OPTIONS;
    readonly minDate = minExpiryDate();
    readonly maxDate = maxExpiryDate();
    readonly maxName = MAX_KEY_NAME_LENGTH;
    readonly throughOptions = [
        { label: 'A new app', value: 'new' as Through },
        { label: 'One I already have', value: 'existing' as Through },
    ];

    appId: McpClientId = DEFAULT_MCP_CLIENT;
    preset: FilePermissionPresetId = 'read-only';
    expiry: ExpiryPreset = '90d';
    customExpiry: Date | null = null;
    customError: string | null = null;
    name = '';
    private nameEdited = false;

    through: Through = 'new';
    extendable: McpToken[] = [];
    extendOptions: ExtendOption[] = [];
    extendId: string | null = null;
    extending = false;
    extendError: string | null = null;

    step: Step = 'form';
    creating = false;
    createError: string | null = null;
    created: CreatedMcpToken | null = null;
    /** The created key's app, kept apart from the picker, which may not change under it. */
    createdApp: McpClientId | null = null;
    createdExpiresAt: string | null = null;
    createdLevel = '';
    copied = false;
    /** The question asked before something would lose an uncopied key. */
    confirmingLeave = false;
    /** What would lose it: closing the dialog (or moving off this way), or leaving the page. */
    leaving: 'close' | 'page' = 'close';
    private pendingLeave: (() => void) | null = null;
    private pendingStay: (() => void) | null = null;

    /** Expires and Name, which most never change, sit behind "Change". */
    moreOptions = false;

    /** The apps-here list's fold, kept here so it outlasts the created-key step. */
    hereOpen = false;

    hinting = false;
    hinted = false;
    hintFailed = false;

    wholeAccount: McpToken[] = [];
    allTokens: McpToken[] = [];

    ngOnInit(): void {
        // A page change would close the dialog with the key in it: the routes that host it ask here.
        this.uncopied.hold(this);
        this.tokens.tokens$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(tokens => {
            this.allTokens = tokens;
            this.describeTokens();
        });
    }

    ngOnDestroy(): void {
        this.uncopied.release(this);
        this.settle(null);
    }

    ngOnChanges(): void {
        if (!this.nameEdited) { this.name = this.defaultName(); }
        this.describeTokens();
        this.hinted = false;
        this.presets = this.presetOptions();
        // A preset the share can never allow falls back to the first one it can (Upload only on an
        // Upload only share), so the default never creates a key that can do nothing here.
        if (this.presets.find(option => option.value === this.preset)?.disabled) {
            this.preset = this.presets.find(option => !option.disabled)?.value ?? 'read-only';
        }
    }

    get app(): McpClient { return mcpClient(this.appId)!; }
    get signsIn(): boolean { return this.app.method === 'oauth'; }
    get placeLabel(): string { return aiPlaceLabel(this.place); }
    /** What the place is, for "this folder", "this bucket" or "this connection". */
    get placeKind(): AiPlaceKind { return aiPlaceKind(this.place); }
    private get chosenPreset(): FilePermissionPreset { return FILE_PERMISSION_PRESETS.find(p => p.id === this.preset)!; }
    get permissions() { return [...this.chosenPreset.permissions]; }

    /** A created key not yet copied would be lost by leaving. */
    get holdsUncopiedKey(): boolean {
        return this.step === 'created' && !!this.created && !this.copied;
    }

    /** Something that must not be cut off: the create request, or a key not yet copied. */
    get guarding(): boolean {
        return this.creating || this.holdsUncopiedKey;
    }

    /** Where a connection shared with you allows less than the chosen access, what the app gets. */
    get sharedWarning(): string | null {
        const shared = this.shared();
        if (!shared) { return null; }
        return aiSharedWarning(shared.floor, shared.grants, this.place, shareLevelNeeded(this.permissions),
            this.connection?.ownerEmail);
    }

    /** Why some presets are off: the share caps what any app gets here. */
    get sharedLimit(): string | null {
        const shared = this.shared();
        if (!shared || !this.presets.some(option => option.disabled)) { return null; }
        return aiSharedLimit(shared.floor, this.connection?.ownerEmail);
    }

    get wholeAccountNames(): string {
        const names = this.wholeAccount.map(token => token.name);
        return names.length <= 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
    }

    get expiresOn(): Date | null {
        if (this.expiry === 'custom') { return this.customExpiry; }
        return new Date(expiryFromPreset(this.expiry));
    }

    get chosenExtend(): McpToken | null {
        return this.extendable.find(token => token.id === this.extendId) ?? null;
    }

    /**
     * Runs `proceed` now, or once the user agrees to lose the key they have not copied; `stay`
     * when they keep it. Nothing runs while the key is being created: the request is this
     * panel's, and it would land in a closed dialog.
     */
    leave(proceed: () => void, stay?: () => void, leaving: 'close' | 'page' = 'close'): void {
        if (this.creating) {
            stay?.();
            return;
        }
        if (!this.holdsUncopiedKey) {
            proceed();
            return;
        }
        // A second question replaces the first, which is answered "stay".
        this.settle(null);
        this.pendingLeave = proceed;
        this.pendingStay = stay ?? null;
        this.leaving = leaving;
        this.confirmingLeave = true;
    }

    leaveAnyway(): void {
        this.copied = true;
        this.settle('leave');
    }

    stay(): void {
        this.settle(null);
    }

    /** Ends the question, running what waited on the answer. */
    private settle(answer: 'leave' | null): void {
        const proceed = this.pendingLeave;
        const stay = this.pendingStay;
        this.pendingLeave = null;
        this.pendingStay = null;
        this.confirmingLeave = false;
        if (answer === 'leave') { proceed?.(); } else { stay?.(); }
    }

    chooseApp(id: McpClientId): void {
        this.appId = id;
        this.hinted = false;
        if (!this.nameEdited) { this.name = this.defaultName(); }
    }

    nameChanged(value: string): void {
        this.name = value;
        this.nameEdited = value !== this.defaultName();
    }

    expiryChanged(value: ExpiryPreset): void {
        this.expiry = value;
        this.customError = null;
        if (value === 'custom' && !this.customExpiry) { this.customExpiry = customExpiryDefault(); }
    }

    create(): void {
        if (this.creating || this.signsIn) { return; }
        const name = this.name.trim() || this.defaultName();
        let expiresAt: string;
        if (this.expiry === 'custom') {
            const error = customExpiryError(this.customExpiry);
            if (error) {
                this.customError = 'required' in error ? 'Pick a date.'
                    : 'past' in error ? 'Pick a date further in the future.' : 'A key can last at most a year.';
                return;
            }
            expiresAt = this.customExpiry!.toISOString();
        } else {
            expiresAt = expiryFromPreset(this.expiry);
        }
        this.creating = true;
        this.createError = null;
        this.tokens.create({
            name: name.slice(0, MAX_KEY_NAME_LENGTH), filePermissions: this.permissions, expiresAt,
            scopes: [aiScopeOf(this.place)],
        }, 'share_dialog').pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: created => {
                this.creating = false;
                this.created = created;
                this.createdApp = this.appId;
                this.createdLevel = this.chosenPreset.label;
                this.createdExpiresAt = created.expiresAt ?? expiresAt;
                this.copied = false;
                this.step = 'created';
                this.moreOptions = false;
                this.scrollToTop();
            },
            error: () => {
                this.creating = false;
                this.createError = 'Couldn’t create the key. Try again.';
            },
        });
    }

    /** The kit sent the key on: copied in a value that holds it, or with a one-click link. */
    keyHandedOff(): void {
        this.copied = true;
        // A page change waiting on the question stays put: the user chose to copy instead.
        this.settle(null);
    }

    done(): void {
        this.leave(() => this.reset());
    }

    /** After a sign-in app is made ready there is nothing left here: closes the Share dialog. */
    close(): void {
        this.leave(() => this.dialogRef?.close());
    }

    private reset(): void {
        this.step = 'form';
        this.created = null;
        this.createdApp = null;
        this.copied = false;
        this.nameEdited = false;
        this.name = this.defaultName();
    }

    /** An app that signs in by itself: its sign-in screen opens on this place for 15 minutes. */
    suggest(): void {
        if (this.hinting) { return; }
        this.hinting = true;
        this.suggested.suggest(aiScopeOf(this.place)).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(saved => {
            this.hinting = false;
            this.hinted = saved;
            this.hintFailed = !saved;
        });
    }

    throughChanged(value: Through): void {
        this.through = value;
        this.extendError = null;
        if (value === 'existing' && !this.extendId) { this.extendId = this.extendable[0]?.id ?? null; }
    }

    /** v2: one more place on a key or app the user has. It keeps its permissions. */
    extend(): void {
        const token = this.chosenExtend;
        if (!token || this.extending) { return; }
        this.extending = true;
        this.extendError = null;
        this.tokens.addScope(token.id, aiScopeOf(this.place)).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: () => {
                this.extending = false;
                this.through = 'new';
                this.extendId = null;
            },
            error: error => {
                this.extending = false;
                const refusal = McpTokenService.placeRefusal(error);
                this.extendError = refusal === 'TokenScopeDuplicate' ? `${token.name} already reaches “${this.place.name}”.`
                    : refusal === 'TokenUnscoped' ? `${token.name} already reaches every connection.`
                        : error?.status === 404 ? `${token.name} no longer works: it was revoked or has expired.`
                            : `Couldn’t add the ${this.placeKind}. Try again.`;
            },
        });
    }

    private extendOption(token: McpToken, datePipe: DatePipe): ExtendOption {
        const kind = token.kind === 'OAUTH' ? 'Signs in' : 'Key';
        const created = `${token.kind === 'OAUTH' ? 'Connected' : 'Created'} ${datePipe.transform(token.createdAt, 'd MMM')}`;
        const used = token.lastUsedAt ? `last used ${datePipe.transform(token.lastUsedAt, 'd MMM')}` : 'never used';
        const places = (token.scopes ?? []).map(scope => scope.keyPrefix || scope.bucket || 'whole connection').join(', ');
        const detail = `${created}, ${used} · ${accessWithHistoryOf(token)} · ${places}`;
        return { label: `${token.name} · ${kind}`, value: token.id, name: token.name, kind, detail };
    }

    /** The created key's step starts at the top of the dialog's scrolling body, wherever the form was scrolled. */
    private scrollToTop(): void {
        setTimeout(() => {
            const body = (this.host.nativeElement as HTMLElement).closest('.panel') as HTMLElement | null;
            body?.scrollTo?.({ top: 0 });
        });
    }

    /** The grants and their floor here, on a connection shared with you; null on your own. */
    private shared(): { grants: SharedScope[]; floor: ReturnType<typeof sharedFloor> } | null {
        const connection = this.connection;
        if (!this.place || !connection || connection.owned !== false) { return null; }
        const grants = connection.scopes
            ?? (connection.permission ? [{ shareId: '', bucket: '', keyPrefix: '', permission: connection.permission }] : []);
        const floor = sharedFloor(grants, {
            connectionId: this.place.connectionId, bucket: this.place.bucket ?? null, keyPrefix: this.place.keyPrefix ?? null,
        });
        return { grants, floor };
    }

    private presetOptions(): PresetOption[] {
        const shared = this.shared();
        return FILE_PERMISSION_PRESETS.map(p => ({
            label: p.label, value: p.id,
            disabled: !!shared && !levelAllowed(shared.floor, shareLevelNeeded(p.permissions)),
        }));
    }

    /** What an existing app will be able to do here, in the words of the presets. */
    get extendWarning(): string | null {
        const token = this.chosenExtend;
        if (!token) { return null; }
        const level = accessPhrase(accessNameOf(token));
        return `${token.name} has ${level}${historyClauseOf(token)} everywhere it reaches, and will have it here too. `
            + 'To give it less, create a new key instead.';
    }

    /** To the AI apps page, which closes the dialog: asks first while a key is uncopied. */
    openAiApps(): void {
        this.leave(() => void this.router.navigate(['/mcp']));
    }

    defaultName(): string {
        return this.place ? defaultKeyName(this.app.name, this.place) : '';
    }

    private describeTokens(): void {
        if (!this.place) { return; }
        this.wholeAccount = aiAppsHere(this.allTokens, this.place).wholeAccount;
        this.extendable = tokensToExtend(this.allTokens, this.place);
        const datePipe = new DatePipe('en-US');
        this.extendOptions = this.extendable.map(token => this.extendOption(token, datePipe));
        if (this.extendId && !this.extendable.some(token => token.id === this.extendId)) { this.extendId = null; }
        if (this.through === 'existing' && !this.extendable.length) { this.through = 'new'; }
    }
}
