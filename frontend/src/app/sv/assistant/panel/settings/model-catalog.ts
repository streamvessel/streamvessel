import { AiServiceKind, ListedModel } from '../api/assistant-api.types';

/**
 * The models the AI services form offers, with a few plain words on each. The user can still type
 * any id: this list only helps them pick. Re-check it when a provider releases or retires a model
 * (Anthropic: the Models overview; OpenAI: developers.openai.com/api/docs/models). An OpenAI-compatible
 * service has none: only its own list could say what it serves.
 *
 * Blurbs compare a model with its neighbours here, not across providers, in seven words at most.
 */
export interface CatalogModel {
    id: string;
    label: string;
    blurb?: string;
    recommended?: boolean;
    /** Still served, but a newer one does the same for less. Listed last, under Earlier versions. */
    earlier?: boolean;
}

/** One row of the model list, from the catalog or a service's own list. */
export interface ModelOption {
    id: string;
    label?: string;
    blurb?: string;
    recommended?: boolean;
    /** The model a service is saved with, which no list offered: kept so it stays pickable. */
    kept?: boolean;
}

export interface ModelGroup {
    label: string;
    items: ModelOption[];
}

/**
 * What the Service field offers: the server's three kinds, and two hosts of open models that are
 * OpenAI-compatible at a known address (`SERVICE_ADDRESSES`). The server sees those two as
 * OPENAI_COMPATIBLE with that address.
 */
export type ServiceChoice = AiServiceKind | 'QWEN' | 'OPENROUTER';

/**
 * Alibaba documents a per-workspace host now, and says this one still works; the user can change it.
 * OpenRouter's API root.
 */
export const SERVICE_ADDRESSES: Partial<Record<ServiceChoice, string>> = {
    QWEN: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    OPENROUTER: 'https://openrouter.ai/api/v1',
};

export function kindOfChoice(choice: ServiceChoice): AiServiceKind {
    return choice === 'QWEN' || choice === 'OPENROUTER' ? 'OPENAI_COMPATIBLE' : choice;
}

/** A saved service's choice: a compatible one at a known host's address is that host. */
export function choiceOf(kind: AiServiceKind, baseUrl: string | null | undefined): ServiceChoice {
    if (kind !== 'OPENAI_COMPATIBLE') return kind;
    const address = (baseUrl ?? '').trim().replace(/\/+$/, '').toLowerCase();
    const known = (Object.entries(SERVICE_ADDRESSES) as [ServiceChoice, string][])
        .find(([, url]) => url.toLowerCase() === address);
    return known ? known[0] : 'OPENAI_COMPATIBLE';
}

export const MODEL_CATALOG: Partial<Record<ServiceChoice, CatalogModel[]>> = {
    ANTHROPIC: [
        { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', blurb: 'Fast and capable, moderate cost', recommended: true },
        { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', blurb: 'Most capable, slower, higher cost' },
        { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', blurb: 'Strongest reasoning, slowest, highest cost' },
        { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', blurb: 'Fastest and cheapest, best for simple requests' },
        { id: 'claude-opus-5', label: 'Claude Opus 5', earlier: true },
        { id: 'claude-sonnet-5', label: 'Claude Sonnet 5', earlier: true },
        { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', earlier: true },
    ],
    OPENAI: [
        { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', blurb: 'Balanced, quick, moderate cost', recommended: true },
        { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', blurb: 'Most capable, slower, higher cost' },
        { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', blurb: 'Fast and cheaper, writes well' },
        { id: 'gpt-6-luna', label: 'GPT-6 Luna', blurb: 'Fastest and cheapest, best for simple requests' },
        { id: 'gpt-5.5', label: 'GPT-5.5', earlier: true },
    ],
    // Alibaba's tier names, which follow its newest model of each tier. Its dated and numbered ids
    // come from the account's own list.
    QWEN: [
        { id: 'qwen-plus', label: 'Qwen Plus', blurb: 'Balanced, quick, moderate cost', recommended: true },
        { id: 'qwen-max', label: 'Qwen Max', blurb: 'Most capable Qwen, slower, higher cost' },
        { id: 'qwen-flash', label: 'Qwen Flash', blurb: 'Fastest and cheapest, best for simple requests' },
    ],
};

export const RECOMMENDED = 'Recommended';
export const OTHER = 'Other models';
export const OPEN = 'Open models';
export const EARLIER = 'Earlier versions';

/** A dated snapshot (`-20251001`, `-2025-08-07`) names the same model as its alias. */
const SNAPSHOT = /^-(\d{8}|\d{4}-\d{2}-\d{2})$/;

function sameModel(catalogId: string, id: string): boolean {
    return sameOrSnapshot(catalogId.toLowerCase(), id.trim().toLowerCase());
}

/** `b` is `a`, or a dated snapshot of it; both already normalised. */
function sameOrSnapshot(a: string, b: string): boolean {
    return a === b || (b.startsWith(a) && SNAPSHOT.test(b.slice(a.length)));
}

/** A live OpenAI list holds embeddings, speech and images too: only chat models can run the assistant. */
const OPENAI_CHAT = /^(gpt-|o\d|chatgpt-)/;
const OPENAI_NOT_CHAT = /(live|translate)/;
/**
 * Models no service runs a chat with, by what their name says: embeddings, speech, images,
 * rerankers. Any list leaves them out, since they cannot run the assistant; the test after saving
 * still checks what is typed.
 */
const NOT_CHAT = /(embed|whisper|tts|dall-e|image|moderation|realtime|audio|transcribe|rerank|speech)/;

function chatModel(choice: ServiceChoice, id: string): boolean {
    const name = id.toLowerCase();
    if (NOT_CHAT.test(name)) return false;
    return choice !== 'OPENAI' || (OPENAI_CHAT.test(name) && !OPENAI_NOT_CHAT.test(name));
}

/**
 * The same model on a host that prefixes its maker and writes versions with dots
 * (`anthropic/claude-sonnet-5.5`, `openai/gpt-6.2-sol`), compared without either.
 */
function hostedName(id: string): string {
    return shortName(id).trim().toLowerCase().replace(/\./g, '-');
}

/** A catalog's entry for a model a host serves under its maker's name, from any provider's catalog. */
function hostedEntry(id: string): CatalogModel | undefined {
    if (!id.includes('/')) return undefined;
    const name = hostedName(id);
    for (const models of Object.values(MODEL_CATALOG)) {
        const found = models.find(model => sameOrSnapshot(hostedName(model.id), name));
        if (found) return found;
    }
    return undefined;
}

/** Choices whose users came for open models: their open models come first. */
const OPEN_FIRST: ServiceChoice[] = ['OPENROUTER', 'OPENAI_COMPATIBLE'];

/**
 * Open models, known by their family whatever the host calls them: `qwen/qwen3-coder` on
 * OpenRouter, `Qwen/Qwen3-Coder-…` on a vLLM, `qwen3-coder:30b` on Ollama. Versions change monthly,
 * so the words name the maker and what the name says it is for, never a ranking.
 */
const OPEN_FAMILIES: { pattern: RegExp; maker: string }[] = [
    { pattern: /qwen|qwq/, maker: 'Alibaba (Qwen)' },
    { pattern: /deepseek/, maker: 'DeepSeek' },
    { pattern: /kimi|moonshot/, maker: 'Moonshot AI (Kimi)' },
    { pattern: /glm|zhipu|z-ai\//, maker: 'Zhipu (GLM)' },
    { pattern: /gpt-oss/, maker: 'OpenAI' },
    { pattern: /llama/, maker: 'Meta (Llama)' },
    { pattern: /mistral|mixtral|devstral|codestral|magistral/, maker: 'Mistral' },
    { pattern: /gemma/, maker: 'Google (Gemma)' },
    { pattern: /minimax/, maker: 'MiniMax' },
];

const FOR_CODE = /coder|devstral|codestral|code/;
const REASONS = /reason|thinking|-r1\b|qwq/;

/** The maker of an open model, by its family, or undefined for a model of no family known here. */
export function openModelMaker(id: string): string | undefined {
    const name = id.toLowerCase();
    return OPEN_FAMILIES.find(candidate => candidate.pattern.test(name))?.maker;
}

/**
 * What an open model's name says it is for, or nothing: the Open models group and the id already
 * say whose it is, so a row does not repeat it.
 */
export function openModelWords(id: string): string | undefined {
    if (!openModelMaker(id)) return undefined;
    const name = id.toLowerCase();
    if (FOR_CODE.test(name)) return 'Made for code';
    if (REASONS.test(name)) return 'Thinks first, slower';
    return undefined;
}

/** A row's title when the service gives no name: the id without the maker a host puts before it. */
export function shortName(id: string): string {
    return id.slice(id.lastIndexOf('/') + 1);
}

/**
 * The service a key's own prefix names, where it names one for certain. Qwen's and most others'
 * keys start with a bare `sk-`, which names nothing.
 */
const KEY_PREFIXES: { pattern: RegExp; choice: ServiceChoice }[] = [
    { pattern: /^sk-ant-/, choice: 'ANTHROPIC' },
    { pattern: /^sk-or-/, choice: 'OPENROUTER' },
    { pattern: /^sk-(proj|svcacct|admin)-/, choice: 'OPENAI' },
];

export function choiceForKey(apiKey: string | null | undefined): ServiceChoice | undefined {
    const key = (apiKey ?? '').trim();
    return KEY_PREFIXES.find(prefix => prefix.pattern.test(key))?.choice;
}

export function hasCatalog(choice: ServiceChoice): boolean {
    return !!MODEL_CATALOG[choice]?.length;
}

export function recommendedModel(choice: ServiceChoice): string {
    return MODEL_CATALOG[choice]?.find(model => model.recommended)?.id ?? '';
}

/** The catalog's entry for an id, a dated snapshot of it included. */
export function describeModel(choice: ServiceChoice, id: string | null | undefined): CatalogModel | undefined {
    if (!id?.trim()) return undefined;
    return MODEL_CATALOG[choice]?.find(model => sameModel(model.id, id));
}

/**
 * The list the form offers. Without a live list, the catalog. With one, what the account can use:
 * catalog entries it lacks are left out, except `keep` (the model the service is saved with, which
 * must stay pickable), its snapshots fold into their catalog entry, and the rest follow, newest first.
 */
export function modelOptions(choice: ServiceChoice, options: { live?: ListedModel[] | null; keep?: string } = {}): ModelGroup[] {
    const catalog = MODEL_CATALOG[choice] ?? [];
    const live = options.live?.filter(model => chatModel(choice, model.id)) ?? null;
    const recommended: ModelOption[] = [];
    const other: ModelOption[] = [];
    const open: ModelOption[] = [];
    const earlier: ModelOption[] = [];

    for (const entry of catalog) {
        const fromLive = live?.find(model => sameModel(entry.id, model.id));
        if (live && !fromLive && !(options.keep && sameModel(entry.id, options.keep))) continue;
        const option: ModelOption = {
            id: entry.id, label: entry.label,
            blurb: fromLive?.description ?? entry.blurb,
            recommended: fromLive?.recommended ?? entry.recommended,
        };
        (option.recommended ? recommended : entry.earlier ? earlier : other).push(option);
    }

    if (live) {
        const extra = live
            .filter(model => !catalog.some(entry => sameModel(entry.id, model.id)))
            .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.id.localeCompare(b.id));
        for (const model of extra) {
            const maker = openModelMaker(model.id);
            const hosted = maker ? undefined : hostedEntry(model.id);
            const option: ModelOption = {
                id: model.id,
                label: model.displayName ?? hosted?.label ?? undefined,
                blurb: model.description ?? (maker ? openModelWords(model.id) : hosted?.blurb),
                recommended: model.recommended ?? undefined,
            };
            (option.recommended ? recommended : maker ? open : other).push(option);
        }
    }

    // The model a service is saved with stays pickable even where no list knows it.
    const keep = options.keep?.trim();
    if (keep && ![...recommended, ...other, ...open, ...earlier].some(model => sameModel(model.id, keep))) {
        other.unshift({ id: keep, kept: true });
    }

    const openGroup = { label: OPEN, items: open };
    const otherGroup = { label: OTHER, items: other };
    return [
        { label: RECOMMENDED, items: recommended },
        ...(OPEN_FIRST.includes(choice) ? [openGroup, otherGroup] : [otherGroup, openGroup]),
        { label: EARLIER, items: earlier },
    ].filter(group => group.items.length);
}

/** The row for an id, a dated snapshot of it included. */
export function findModel(groups: ModelGroup[], id: string | null | undefined): ModelOption | undefined {
    if (!id?.trim()) return undefined;
    for (const group of groups) {
        const found = group.items.find(model => sameModel(model.id, id));
        if (found) return found;
    }
    return undefined;
}

/** The groups' rows whose id or name holds the query; an empty query keeps them all. */
export function filterModels(groups: ModelGroup[], query: string | null | undefined): ModelGroup[] {
    const needle = (query ?? '').trim().toLowerCase();
    if (!needle) return groups;
    return groups
        .map(group => ({
            ...group,
            items: group.items.filter(model => model.id.toLowerCase().includes(needle) || !!model.label?.toLowerCase().includes(needle)),
        }))
        .filter(group => group.items.length);
}

/** What a screen reader says for a row: its name, whether it is recommended, its blurb, then the id. */
export function spokenModel(model: ModelOption): string {
    return [model.label, model.recommended ? 'recommended' : null, model.blurb, model.id].filter(Boolean).join(', ');
}
