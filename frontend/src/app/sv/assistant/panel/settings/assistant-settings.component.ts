import {
    afterEveryRender, afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, Injector, OnInit, signal,
    ViewChild, ViewEncapsulation,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AutoComplete } from 'primeng/autocomplete';
import { Subscription } from 'rxjs';
import { AssistantApiService } from '../api/assistant-api.service';
import {
    AiService, AiServiceRequest, AssistantErrorCode, BucketPermission, ListedModel, ModelListRequest,
} from '../api/assistant-api.types';
import { AssistantContextService } from '../assistant-context.service';
import { toDate } from '../../../storage-manager/common/compact-date';
import { errorCodeOf, settingsFailure, wordsFor } from '../assistant-errors';
import { AssistantPanelState } from '../assistant-panel-state.service';
import {
    choiceForKey, choiceOf, describeModel, EARLIER, filterModels, findModel, hasCatalog, kindOfChoice, ModelGroup,
    ModelOption, modelOptions, openModelMaker, RECOMMENDED, recommendedModel, SERVICE_ADDRESSES, ServiceChoice, shortName,
    spokenModel,
} from './model-catalog';

/**
 * The Service field's choices. `keysAt`: where an account's API keys are made. The model to start
 * from is the catalog's recommended one; Qwen and OpenRouter also bring their address.
 */
export const AI_SERVICE_CHOICES: { value: ServiceChoice; label: string; keysAt?: string }[] = [
    { value: 'ANTHROPIC', label: 'Anthropic', keysAt: 'https://console.anthropic.com/settings/keys' },
    { value: 'OPENAI', label: 'OpenAI', keysAt: 'https://platform.openai.com/api-keys' },
    { value: 'QWEN', label: 'Qwen (Alibaba Cloud)' },
    { value: 'OPENROUTER', label: 'OpenRouter (open models and more)', keysAt: 'https://openrouter.ai/settings/keys' },
    { value: 'OPENAI_COMPATIBLE', label: 'OpenAI-compatible (your own URL)' },
];

export const UNLISTED_MODEL = 'Not in the list. The test after saving checks it works with tools.';
export const TYPE_MODEL = 'Type the model as your service names it.';
/** No list yet, and no key to ask with: the list is one step away. */
export const TYPE_OR_ENTER_KEY = 'Type the model\'s name, or enter the API key above to pick from your account\'s models.';
export const IN_ACCOUNT_LIST = 'From your account\'s list.';
/** A server older than the route, or a service deleted meanwhile, answers 404 with no code of ours. */
export const LIST_NOT_OFFERED = 'Your account\'s models could not be listed here. Reload the page, or type the model\'s name.';
const MODEL_HINT_ID = 'ai-service-model-hint';
/** Shorter than the chat's first-run line: the form itself says the rest. */
export const SETTINGS_INTRO = 'Connect your own AI account. Your files and questions go to it.';
export const SAVED_MODEL = 'In use';

/** What is said under the key field of a saved service. */
export const SAVED_KEY_STAYS = 'The saved key stays until you save.';
export const NEW_KEY_HINT = 'Stored encrypted and never shown again.';
export const ENTER_NEW_KEY = 'Enter the new key, or keep the saved one.';
const KEY_HINT_ID = 'ai-service-key-hint';

const SHORT_DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const LONG_DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * What the form shows of a saved key: `•••• a1b2` when the server kept its end, the date it was saved,
 * and the same in words for a screen reader. Never the key: the server does not answer it.
 */
export function savedKeyView(service: Pick<AiService, 'keyHint' | 'keySavedAt'>): { shown: string; date: string | null; spoken: string } {
    const known = toDate(service.keySavedAt);
    const hint = service.keyHint?.trim() || null;
    const spoken = (hint ? `Saved key ending in ${hint.split('').join(' ')}` : 'A key is saved')
        + (known ? `, saved ${LONG_DATE.format(known)}` : '');
    return { shown: hint ? `•••• ${hint}` : 'Saved key', date: known ? `Saved ${SHORT_DATE.format(known)}` : null, spoken };
}

/**
 * Where a key goes, in words: the service's name, or for an address of the user's own its host
 * ("the new address" while it is empty), so two such services are told apart.
 */
function placeName(choice: ServiceChoice, baseUrl: string | null | undefined): string {
    if (kindOfChoice(choice) !== 'OPENAI_COMPATIBLE' || SERVICE_ADDRESSES[choice]) return choiceLabel(choice);
    try {
        return new URL((baseUrl ?? '').trim()).host || 'the new address';
    } catch {
        return 'the new address';
    }
}

/** The name a new service starts with, until the user gives one of their own. */
export function defaultName(choice: ServiceChoice): string {
    return choice === 'OPENAI_COMPATIBLE' ? 'My AI service' : choiceLabel(choice);
}

/**
 * Room below the field enough to open the list there, as a dropdown is expected to: about two and a
 * half rows, which scroll. Opening above would cover the fields the user just filled in.
 */
const ROOM_BELOW_ENOUGH = 150;

/**
 * The list wanted in pixels, at most `max`, at least 8rem: the room below the field when there is
 * enough of it, else the roomier side. Sized to fit, it opens on that side.
 */
export function listPixels(roomBelow: number, roomAbove: number, max: number): number {
    const room = roomBelow >= ROOM_BELOW_ENOUGH ? roomBelow : Math.max(roomBelow, roomAbove);
    return Math.max(128, Math.min(max, Math.floor(room)));
}

function choiceInfo(choice: ServiceChoice) {
    return AI_SERVICE_CHOICES.find(option => option.value === choice);
}

/** "Anthropic", or the host a compatible service's address names, else "OpenAI-compatible …". */
export function serviceLabel(service: Pick<AiService, 'kind' | 'baseUrl'>): string {
    return choiceLabel(choiceOf(service.kind, service.baseUrl));
}

/** A choice's name without what its brackets add: "OpenRouter", "OpenAI-compatible". */
function choiceLabel(choice: ServiceChoice): string {
    return choiceInfo(choice)?.label.replace(/ \(.*\)$/, '') ?? choice;
}

export interface BucketPermissionGroup {
    aiServiceId: string;
    /** The AI service as the user named it. */
    name: string;
    /** Where its files go: "Anthropic", or the host of a compatible service. */
    sentTo: string;
    rows: { permission: BucketPermission; connectionName: string }[];
}

/** The buckets the assistant may read, by AI service, in the order the services are listed. */
export function bucketPermissionGroups(permissions: readonly BucketPermission[], services: readonly AiService[],
                                       connectionName: (connectionId: string) => string | null): BucketPermissionGroup[] {
    const groups = new Map<string, BucketPermissionGroup>();
    for (const service of services) {
        groups.set(service.id, { aiServiceId: service.id, name: service.name, sentTo: serviceLabel(service), rows: [] });
    }
    for (const permission of permissions) {
        let group = groups.get(permission.aiServiceId);
        if (!group) {
            group = { aiServiceId: permission.aiServiceId, name: 'An AI service', sentTo: 'that AI service', rows: [] };
            groups.set(permission.aiServiceId, group);
        }
        group.rows.push({ permission, connectionName: connectionName(permission.connectionId) ?? 'A connection' });
    }
    return [...groups.values()].filter(group => group.rows.length);
}

interface ServiceForm {
    /** Null adds one. */
    id: string | null;
    /** Saved as the server's kind (`kindOfChoice`) and, for Qwen and OpenRouter, their address. */
    choice: ServiceChoice;
    name: string;
    baseUrl: string;
    model: string;
    apiKey: string;
    isDefault: boolean;
    /** Set once the user types a name; until then the name follows the service. */
    nameEdited: boolean;
    /** The user asked to replace a saved service's key: its field is an input until they keep the saved one. */
    replacingKey: boolean;
}

/**
 * The key field: a new service's input; a saved key shown, not editable (`saved`); an input the user
 * asked for to replace it (`replace`); or one the form asks for because the service or address no
 * longer matches what the saved key was given for (`required`). No fake value is ever put in an
 * input, so none can be sent as the key or kept by a password manager.
 */
export type KeyState = 'new' | 'saved' | 'replace' | 'required';

type TestState =
    | { state: 'testing' }
    | { state: 'passed'; model?: string }
    | { state: 'failed'; message: string; toolsUnsupported: boolean };

/** The account's own list of models, asked for one kind, address and key (`request`). */
type AccountModels =
    | { state: 'idle' }
    | { state: 'loading'; request: string }
    | { state: 'loaded'; request: string; models: ListedModel[] }
    | { state: 'failed'; request: string; message: string; noList: boolean; badKey: boolean; code: AssistantErrorCode | null };

@Component({
    styleUrl: './assistant-settings.component.scss',
    // Unscoped like the panel's own sheet, which these rules came from.
    encapsulation: ViewEncapsulation.None,
    selector: 'app-assistant-settings',
    templateUrl: './assistant-settings.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class AssistantSettingsComponent implements OnInit {

    protected readonly choices = AI_SERVICE_CHOICES;
    protected readonly serviceLabel = serviceLabel;
    protected readonly kindOfChoice = kindOfChoice;
    protected readonly intro = SETTINGS_INTRO;
    protected readonly shortName = shortName;
    protected readonly keysAt = computed(() => {
        const form = this.form();
        return form ? choiceInfo(form.choice)?.keysAt ?? null : null;
    });

    /** The account's own list, once asked for (`listModels`); until then, and if it fails, the catalog. */
    protected readonly accountModels = signal<AccountModels>({ state: 'idle' });
    /** Which list the field offers: the built-in one, or the account's once it has come. */
    protected readonly listSource = signal<'suggested' | 'account'>('suggested');
    protected readonly hasCatalog = computed(() => {
        const form = this.form();
        return !!form && hasCatalog(form.choice);
    });
    /**
     * Every model the form offers for its kind: the account's list when it has come, else the catalog.
     * The one a service is saved with is always among them.
     */
    protected readonly models = computed<ModelGroup[]>(() => {
        const form = this.form();
        if (!form) return [];
        const account = this.accountModels();
        const live = this.listSource() === 'account' && account.state === 'loaded' ? account.models : null;
        return modelOptions(form.choice, { keep: this.storedService()?.model, live });
    });
    /** How many models the account's list offers: what it sent, less what cannot chat. */
    private readonly accountCount = computed(() => {
        const form = this.form();
        const account = this.accountModels();
        if (!form || account.state !== 'loaded') return 0;
        return modelOptions(form.choice, { live: account.models })
            .reduce((count, group) => count + group.items.length, 0);
    });
    /** The Suggested choice is the one showing: the user's pick, and there is a catalog to show. */
    protected readonly suggestedOn = computed(() => this.listSource() === 'suggested' && this.hasCatalog());
    /** A list to pick from, the catalog's or the account's; otherwise the field is typed. */
    protected readonly hasList = computed(() => this.models().some(group => group.items.some(model => !model.kept)));
    /** A key to ask with: one typed, or the stored one while the kind and address are still its own. */
    protected readonly canListModels = computed(() => !!this.modelListRequest());
    /** What the autocomplete shows: the models whose id or name holds what was typed, or all of them from the button. */
    protected readonly suggestions = signal<ModelGroup[]>([]);
    /** The line under the field: what the chosen model is good for, or that the list does not know it. */
    protected readonly modelHint = computed(() => {
        const form = this.form();
        if (!form) return null;
        const known = findModel(this.models(), form.model);
        if (known && !known.kept) {
            const maker = openModelMaker(known.id);
            const words = [
                known.label ?? (maker ? shortName(known.id) : null), known.recommended ? RECOMMENDED : null,
                maker ? `Open model by ${maker}` : null, known.blurb,
            ].filter(Boolean).join(' · ');
            return words || IN_ACCOUNT_LIST;
        }
        if (!this.hasList()) {
            const account = this.accountModels();
            // The line under the list says it already.
            if (account.state === 'failed' && account.noList) return null;
            return account.state === 'idle' && !this.canListModels() ? TYPE_OR_ENTER_KEY : TYPE_MODEL;
        }
        return form.model.trim() ? UNLISTED_MODEL : null;
    });
    /** A picked row saves its id; typed text is kept as typed. */
    protected readonly modelValue = (option: ModelOption | string) => typeof option === 'string' ? option : option?.id;
    /** The input shows the id (PrimeNG falls back to the value when this answers nothing); a row is read whole. */
    protected readonly modelLabel = (option: ModelOption | string | null | undefined) =>
        option == null ? undefined : typeof option === 'string' ? option : spokenModel(option);

    @ViewChild(AutoComplete) private modelPicker?: AutoComplete;
    /** The list being asked for: cancelled when the form moves on, so it holds no place at the server. */
    private listCall?: Subscription;

    /**
     * Fitted to the room beside the field as the list opens (`fitList`): at most 22rem, or half the
     * screen on a phone.
     */
    protected readonly listHeight = signal('22rem');
    /** Earlier versions are folded away from the full list; typing finds them. */
    protected readonly hiddenEarlier = signal(0);

    protected readonly form = signal<ServiceForm | null>(null);
    protected readonly saving = signal(false);
    protected readonly formProblem = signal<string | null>(null);
    protected readonly tests = signal<Record<string, TestState>>({});
    protected readonly deleting = signal<string | null>(null);
    protected readonly listProblem = signal<string | null>(null);
    /** Null until read. */
    protected readonly permissions = signal<BucketPermission[] | null>(null);
    protected readonly permissionsFailed = signal(false);
    protected readonly permissionProblem = signal<string | null>(null);
    protected readonly permissionGroups = computed(() =>
        bucketPermissionGroups(this.permissions() ?? [], this.state.aiServices() ?? [], id => this.context.nameOf(id)));

    constructor(
        protected state: AssistantPanelState,
        private api: AssistantApiService,
        private context: AssistantContextService,
        private host: ElementRef<HTMLElement>,
        private destroyRef: DestroyRef,
        private injector: Injector,
    ) {
        // The autocomplete and the password field draw their own inputs and have no input for these,
        // so they are set on them once drawn.
        afterEveryRender({ write: () => { this.markModelInput(); this.markKeyInput(); } });
        this.destroyRef.onDestroy(() => this.listCall?.unsubscribe());
    }

    ngOnInit(): void {
        if (this.state.needsAiService()) {
            this.add();
        }
        this.loadPermissions();
    }

    private loadPermissions(): void {
        this.permissionsFailed.set(false);
        this.api.bucketPermissions().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: permissions => this.permissions.set(permissions),
            error: () => this.permissionsFailed.set(true),
        });
    }

    add(): void {
        this.formProblem.set(null);
        this.resetList();
        this.form.set({
            id: null, choice: 'ANTHROPIC', name: defaultName('ANTHROPIC'), baseUrl: '', model: recommendedModel('ANTHROPIC'),
            apiKey: '', isDefault: !this.state.aiServices()?.length, nameEdited: false, replacingKey: false,
        });
    }

    /** A saved service's list is asked for at once: its stored key is already where it belongs. */
    edit(service: AiService): void {
        this.formProblem.set(null);
        this.form.set({
            id: service.id, choice: choiceOf(service.kind, service.baseUrl), name: service.name, baseUrl: service.baseUrl ?? '',
            model: service.model, apiKey: '', isDefault: service.isDefault, nameEdited: true, replacingKey: false,
        });
        this.resetList();
        this.listModels();
    }

    cancel(): void {
        this.form.set(null);
        this.resetList();
    }

    /** Back to the catalog, with any list being asked for cancelled. */
    private resetList(): void {
        this.listCall?.unsubscribe();
        this.accountModels.set({ state: 'idle' });
        this.listSource.set('suggested');
    }

    update<K extends keyof ServiceForm>(field: K, value: ServiceForm[K]): void {
        const form = this.form();
        if (!form) return;
        const next = { ...form, [field]: value };
        if (field === 'name') {
            next.nameEdited = true;
        }
        if (field === 'choice') {
            const choice = value as ServiceChoice;
            // A new service brings its recommended model, unless the user named one of their own.
            if (!form.model.trim() || form.model === recommendedModel(form.choice)) {
                next.model = recommendedModel(choice);
            }
            // A known host brings its address; leaving one for your own URL starts it empty.
            if (SERVICE_ADDRESSES[choice]) {
                next.baseUrl = SERVICE_ADDRESSES[choice];
            } else if (SERVICE_ADDRESSES[form.choice] && form.baseUrl === SERVICE_ADDRESSES[form.choice]) {
                next.baseUrl = '';
            }
            if (!form.nameEdited) {
                next.name = defaultName(choice);
            }
        }
        this.form.set(next);
        // A list belongs to the kind, address and key it was asked with.
        const account = this.accountModels();
        if (account.state !== 'idle' && account.request !== requestKey(this.modelListRequest())) {
            this.resetList();
        }
        // Another service at a known address, with the key already there, asks at once. An address
        // of the user's own asks when its field is left (`keyEntered`): never per keystroke, since a
        // half-typed host is someone else's, and never for one kept hidden while another service was chosen.
        if (field === 'choice' && (kindOfChoice(next.choice) !== 'OPENAI_COMPATIBLE' || SERVICE_ADDRESSES[next.choice])) {
            this.askIfReady();
        }
    }

    /**
     * A key pasted, or the key or address field left with a key in it, brings the account's list
     * without a click. A paste is the whole key at once; what is typed by hand is asked for when its
     * field is left.
     */
    keyEntered(): void {
        // A paste lands in the field, and so in the form, after its event.
        setTimeout(() => this.askIfReady());
    }

    private askIfReady(): void {
        const form = this.form();
        if (form?.apiKey.trim() && this.accountModels().state === 'idle' && this.canListModels()) {
            this.listModels();
        }
    }

    /** The account's list, asked for first if it has not come. */
    showAccountModels(): void {
        if (this.accountModels().state === 'loaded') {
            this.listSource.set('account');
        } else if (this.accountModels().state !== 'loading') {
            this.listModels();
        }
    }

    /** The service a pasted key's prefix names, when it is not the one chosen. */
    protected readonly keySuggestion = computed(() => {
        const form = this.form();
        const named = choiceForKey(form?.apiKey);
        return named && form && named !== form.choice ? { choice: named, label: choiceLabel(named) } : null;
    });

    useSuggestedService(): void {
        const suggestion = this.keySuggestion();
        if (suggestion) {
            this.update('choice', suggestion.choice);
        }
    }

    /** A refusal of the key itself is said under the key, where it can be fixed. */
    protected readonly keyProblem = computed(() => {
        const account = this.accountModels();
        if (account.state !== 'failed' || !account.badKey) return null;
        // The saved key was what was asked with: its service turned it away, and Replace key is beside this.
        if (this.keyState() === 'saved' && account.code === 'AiServiceRejectedKey') {
            return `${this.savedKey()?.place ?? 'Your AI service'} refused the saved key. Replace it to go on.`;
        }
        return account.message;
    });

    /** Which key field the form shows: see `KeyState`. */
    protected readonly keyState = computed<KeyState | null>(() => {
        const form = this.form();
        if (!form) return null;
        const stored = this.storedService();
        if (!form.id || !stored) return 'new';
        if (!storedKeyFits(stored, form)) return 'required';
        // A key typed for another service follows the user back here as a replacement, never hidden.
        return form.replacingKey || form.apiKey ? 'replace' : 'saved';
    });

    /** The saved key as the form shows it, and what the service and address it was saved for are called. */
    protected readonly savedKey = computed(() => {
        const stored = this.storedService();
        if (!stored) return null;
        return { ...savedKeyView(stored), place: placeName(choiceOf(stored.kind, stored.baseUrl), stored.baseUrl) };
    });

    /** Where a key typed now would go, in words: "Anthropic", or an address's host. */
    protected readonly newPlace = computed(() => {
        const form = this.form();
        return form ? placeName(form.choice, form.baseUrl) : '';
    });

    /** The line under the key input. */
    protected readonly keyHint = computed(() => this.keyState() === 'replace' ? SAVED_KEY_STAYS : NEW_KEY_HINT);

    /** Turns the saved key into an empty input, and moves there. The saved key stays until Save. */
    replaceKey(): void {
        this.update('replacingKey', true);
        this.focusAfterRender('input#ai-service-key');
    }

    /** Drops what was typed for a replacement and shows the saved key again, its account's models with it. */
    keepSavedKey(): void {
        const form = this.form();
        if (!form) return;
        this.form.set({ ...form, apiKey: '', replacingKey: false });
        this.resetList();
        this.listModels();
        this.focusAfterRender('[data-testid="ai-service-replace-key"] button');
    }

    /** Back to the service and address the saved key was given for, with that key. */
    backToSavedKey(): void {
        const form = this.form();
        const stored = this.storedService();
        if (!form || !stored) return;
        // A model the other service brought (its recommended one) goes back with it; one the user typed stays.
        const model = form.model === recommendedModel(form.choice) ? stored.model : form.model;
        this.form.set({ ...form, choice: choiceOf(stored.kind, stored.baseUrl), baseUrl: stored.baseUrl ?? '', model });
        this.keepSavedKey();
    }

    private focusAfterRender(selector: string): void {
        afterNextRender({
            read: () => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(),
        }, { injector: this.injector });
    }

    /** Asks the AI service which models the key may use. The catalog stays until it answers, and if it fails. */
    listModels(): void {
        const request = this.modelListRequest();
        if (!request) return;
        const key = requestKey(request);
        this.listCall?.unsubscribe();
        this.accountModels.set({ state: 'loading', request: key });
        this.listCall = this.api.listModels(request).subscribe({
            next: list => {
                if (this.settleList(key, { state: 'loaded', request: key, models: list.models ?? [] })) {
                    this.listSource.set('account');
                }
            },
            error: error => {
                // A service with no list: its own "404 Not found" says nothing the next step does not.
                const code = errorCodeOf(error);
                const noList = code === 'ModelListUnavailable';
                this.settleList(key, {
                    state: 'failed', request: key, noList,
                    badKey: code === 'AiServiceRejectedKey' || code === 'SecretKeyUnreadable',
                    code,
                    message: noList ? wordsFor('ModelListUnavailable') : listFailure(error),
                });
            },
        });
    }

    /** An answer for a kind, address or key the form has moved on from is dropped. */
    private settleList(key: string, settled: AccountModels): boolean {
        const current = this.accountModels();
        if (current.state === 'loading' && current.request === key) {
            this.accountModels.set(settled);
            return true;
        }
        return false;
    }

    private readonly storedService = computed(() => {
        const form = this.form();
        return form?.id ? this.state.aiServices()?.find(service => service.id === form.id) : undefined;
    });

    private readonly modelListRequest = computed<ModelListRequest | null>(() => {
        const form = this.form();
        if (!form) return null;
        const kind = kindOfChoice(form.choice);
        const baseUrl = kind === 'OPENAI_COMPATIBLE' ? form.baseUrl.trim() : null;
        if (kind === 'OPENAI_COMPATIBLE' && !baseUrl) return null;
        if (form.apiKey.trim()) {
            return { kind, baseUrl, apiKey: form.apiKey.trim() };
        }
        const stored = this.storedService();
        return stored && storedKeyFits(stored, form) ? { kind, baseUrl, serviceId: stored.id } : null;
    });

    /**
     * The rows for what was typed, or the whole list from the button. The whole list puts the model a
     * service is saved with first, under In use, and folds earlier versions away: typing finds them.
     */
    suggestModels(query: string): void {
        this.fitList();
        const groups = filterModels(this.models(), query);
        if (query?.trim()) {
            this.hiddenEarlier.set(0);
            this.suggestions.set(groups);
            return;
        }
        const saved = this.storedService()?.model?.trim();
        const found = saved ? findModel(groups, saved) : undefined;
        // The saved id exactly, a dated snapshot included: picking it must not turn it into the alias
        // whose row lends it a name and words.
        const inUse = found && { ...found, id: saved };
        const earlier = groups.find(group => group.label === EARLIER);
        const shown = groups
            .filter(group => group.label !== EARLIER)
            .map(group => ({ ...group, items: group.items.filter(model => model !== found) }))
            .filter(group => group.items.length);
        this.hiddenEarlier.set(earlier?.items.filter(model => model !== found).length ?? 0);
        this.suggestions.set([...(inUse ? [{ label: SAVED_MODEL, items: [inUse] }] : []), ...shown]);
    }

    /**
     * Fits the list to the room beside the field, where it stands: the page does not move. It opens
     * below unless that room is cramped (`listPixels`). On a phone the keyboard's half of the screen
     * is not room.
     */
    private fitList(): void {
        const input = this.host.nativeElement.querySelector<HTMLInputElement>('input#ai-service-model');
        if (!input || typeof window === 'undefined') return;
        const field = input.getBoundingClientRect();
        const viewport = window.visualViewport?.height ?? window.innerHeight;
        const phone = window.matchMedia?.('(max-width: 640px)').matches;
        const max = phone ? viewport * 0.5 : 352;
        // Beside the rows the panel holds its footer and padding, and PrimeNG flips a panel that would not fit.
        const panelExtra = 56;
        this.listHeight.set(`${listPixels(viewport - field.bottom - panelExtra, field.top - panelExtra, max)}px`);
    }

    /**
     * A picked row's label is what a screen reader hears, and PrimeNG writes it into the input as the
     * pick lands. The saved value is the id, and the input shows what is saved.
     */
    showPickedId(option: ModelOption | string): void {
        const id = this.modelValue(option);
        if (!this.modelPicker || !id) return;
        // Its own value becomes the id, so a later redraw shows the id too, even when the pick
        // changed nothing and ngModel writes nothing back.
        this.modelPicker.writeModelValue(id);
        this.modelPicker.updateInputValue();
    }

    /**
     * What the switch and the line under the field say about the account's list. The line says only
     * what the switch does not: asking, why it failed (a refused key is said under the key), an
     * empty list, or OpenRouter's filter (the server).
     */
    protected readonly listStatus = computed(() => {
        const account = this.accountModels();
        const count = this.accountCount();
        const status = { label: 'My account', text: '', problem: false, noList: false };
        if (account.state === 'loading') {
            return { ...status, label: 'My account…', text: 'Asking your AI service for its models…' };
        }
        if (account.state === 'loaded') {
            const text = !count ? 'Your AI service listed no models the assistant can use. Type one.'
                : this.form()?.choice === 'OPENROUTER' && this.listSource() === 'account' ? 'Only models that can use tools are shown.'
                : '';
            return { ...status, label: `My account · ${count}`, text };
        }
        if (account.state === 'failed' && !account.badKey) {
            // A service with no list is no fault of the user's: said plainly, not as an error, and not asked again.
            const text = !account.noList ? account.message
                : `${account.message} ${this.hasList() ? 'Pick one below or type its name.' : 'Type the model\'s name as your service gives it.'}`;
            return { ...status, text, problem: !account.noList, noList: account.noList };
        }
        return status;
    });

    /** "Anthropic · Claude Sonnet 5.5", or the id itself for a model the list does not know. */
    protected serviceModel(service: AiService): string {
        return describeModel(choiceOf(service.kind, service.baseUrl), service.model)?.label ?? service.model;
    }

    protected readonly missing = computed(() => {
        const form = this.form();
        if (!form) return null;
        if (!form.name.trim()) return 'Give it a name.';
        if (!form.model.trim()) return 'Name the model.';
        // http or https is the server's to decide: it allows http to hosts it is set up to trust.
        const kind = kindOfChoice(form.choice);
        if (kind === 'OPENAI_COMPATIBLE' && !form.baseUrl.trim()) return 'Give its address.';
        if (!form.apiKey.trim()) {
            const state = this.keyState();
            if (state === 'new') return 'Enter the API key.';
            if (state === 'required') return `Enter the API key for ${this.newPlace()}.`;
            if (state === 'replace') return ENTER_NEW_KEY;
        }
        return null;
    });

    save(): void {
        const form = this.form();
        if (!form || this.missing()) return;
        const kind = kindOfChoice(form.choice);
        const request: AiServiceRequest = {
            kind,
            name: form.name.trim(),
            model: form.model.trim(),
            baseUrl: kind === 'OPENAI_COMPATIBLE' ? form.baseUrl.trim() : null,
            isDefault: form.isDefault,
            // Write-only: left out on a change, it keeps the stored key.
            ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
        };
        this.saving.set(true);
        this.formProblem.set(null);
        const saved$ = form.id ? this.api.updateAiService(form.id, request) : this.api.addAiService(request);
        saved$.subscribe({
            next: saved => {
                this.saving.set(false);
                this.form.set(null);
                this.resetList();
                this.state.loadAiServices();
                this.test(saved, true);
            },
            error: error => {
                this.saving.set(false);
                this.formProblem.set(settingsFailure(error));
            },
        });
    }

    /**
     * After a save, a passing test opens the chat: the user came to settings to start one. Not if
     * they have since started something else here, which leaving would throw away.
     */
    test(service: AiService, chatWhenPassed = false): void {
        this.setTest(service.id, { state: 'testing' });
        this.api.testAiService(service.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: result => {
                this.setTest(service.id, { state: 'passed', model: result.model });
                if (chatWhenPassed && this.form() === null && this.deleting() === null) this.state.showChatForInput();
            },
            error: error => this.setTest(service.id, {
                state: 'failed', message: settingsFailure(error), toolsUnsupported: errorCodeOf(error) === 'ToolsUnsupported',
            }),
        });
    }

    remove(service: AiService): void {
        this.listProblem.set(null);
        this.api.deleteAiService(service.id).subscribe({
            next: () => {
                this.deleting.set(null);
                // The server deletes what the service may read with it.
                this.permissions.update(list => list && list.filter(row => row.aiServiceId !== service.id));
                this.state.loadAiServices();
            },
            error: error => {
                this.deleting.set(null);
                this.listProblem.set(settingsFailure(error));
            },
        });
    }

    /** The assistant on that AI service asks again before it next reads the bucket. */
    takeBack(permission: BucketPermission): void {
        this.permissionProblem.set(null);
        this.api.deleteBucketPermission(permission.id).subscribe({
            next: () => this.permissions.update(list => (list ?? []).filter(row => row.id !== permission.id)),
            error: () => this.permissionProblem.set('That could not be taken back. Try again.'),
        });
    }

    protected testOf(id: string): TestState | undefined {
        return this.tests()[id];
    }

    protected answeredAs(test: TestState): string {
        return test.state === 'passed' && test.model ? ` as ${test.model}` : '';
    }

    protected failedWith(test: TestState): string {
        return test.state === 'failed' ? test.message : '';
    }

    protected cannotUseTools(test: TestState): boolean {
        return test.state === 'failed' && test.toolsUnsupported;
    }

    /** The service's form is open, under its own row or, for a new one, at the top. */
    protected editingId(): string | null | undefined {
        return this.form()?.id;
    }

    /** A model id is no word to correct or capitalise, and the line under the field describes it. */
    private markModelInput(): void {
        this.markInput('input#ai-service-model', MODEL_HINT_ID, {});
    }

    /**
     * An API key is no password: no password manager may offer to fill or keep it, and the browser
     * may not fill the user's sign-in password into it either.
     */
    private markKeyInput(): void {
        this.markInput('input#ai-service-key', KEY_HINT_ID, {
            'autocomplete': 'off', 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-bwignore': '',
        });
    }

    /** Sets, once per drawn input, no spell checking or autocorrection, the line that describes it, and `extra`. */
    private markInput(selector: string, hintId: string, extra: Record<string, string>): void {
        const input = this.host.nativeElement.querySelector<HTMLInputElement>(selector);
        if (!input || input.getAttribute('aria-describedby') === hintId) return;
        const attributes = { ...extra, spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', 'aria-describedby': hintId };
        Object.entries(attributes).forEach(([name, value]) => input.setAttribute(name, value));
    }

    private setTest(id: string, test: TestState): void {
        this.tests.update(tests => ({ ...tests, [id]: test }));
    }
}

/** Which kind, address and key a list was asked with; the key itself is not kept. */
function requestKey(request: ModelListRequest | null): string {
    if (!request) return '';
    return [request.kind, request.baseUrl ?? '', request.serviceId ?? '', request.apiKey ? keyMark(request.apiKey) : ''].join('|');
}

/** Enough to tell one typed key from the next without holding it in another field. */
function keyMark(apiKey: string): string {
    let hash = 0;
    for (let index = 0; index < apiKey.length; index++) {
        hash = (hash * 31 + apiKey.charCodeAt(index)) | 0;
    }
    return `${apiKey.length}:${hash}`;
}

/** The server keeps a stored key only for the kind and address it was given for. */
function storedKeyFits(stored: AiService, form: ServiceForm): boolean {
    const kind = kindOfChoice(form.choice);
    const baseUrl = kind === 'OPENAI_COMPATIBLE' ? form.baseUrl.trim() : null;
    return stored.kind === kind && (stored.baseUrl ?? null) === baseUrl;
}

/** A 404 with no code of ours: a server older than the route, or a service deleted meanwhile. */
function listFailure(error: unknown): string {
    const status = (error as { status?: number })?.status;
    if (status === 404 && !errorCodeOf(error)) {
        return LIST_NOT_OFFERED;
    }
    return settingsFailure(error);
}
