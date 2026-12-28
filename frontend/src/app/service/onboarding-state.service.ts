import { Injectable } from '@angular/core';
import { KeyValueStorage } from './runtime/key-value-storage';

const WELCOME_KEY = 'onboarding_welcome_shown';
const FIRST_BUCKET_KEY = 'first_bucket_listed_at';
const INSTALL_AT_KEY = 'extension_install_at';
const FIRST_CONNECTION_KEY = 'first_connection_created_at';
const CONNECTIONS_CTA_DISMISSED_KEY = 'connections_cta_dismissed';

export type RatePromptPersistedState =
    | 'idle'
    | 'snoozed'
    | 'done_rated'
    | 'done_feedback'
    | 'dismissed_forever';

/** The account prompt has no follow-up step, so it needs three of the five above. */
export type AccountCtaPersistedState = 'idle' | 'snoozed' | 'dismissed_forever';

/** What any paced prompt may persist. Keeping this a union is what stops a typo'd
 *  state from being written, read back as 'idle', and resurrecting a dismissed prompt. */
export type PromptPersistedState = RatePromptPersistedState | AccountCtaPersistedState;

/**
 * A paced engagement prompt, which is also the prefix of the five keys holding its
 * pacing — `<id>_state`, `_next_check_at`, `_last_shown_at`, `_shown_count`,
 * `_backoff_step`. The names predate the prefix, so adding a prompt here is free
 * but renaming one strands whatever a released build already wrote.
 */
export type PromptId = 'rate_prompt' | 'account_cta';

const VALID_STATES: ReadonlyArray<string> =
    ['idle', 'snoozed', 'done_rated', 'done_feedback', 'dismissed_forever'];

@Injectable({ providedIn: 'root' })
export class OnboardingStateService {

    /** Once seen, always seen: `firstRunGuard` asks on every visit home, and storage need not. */
    private welcomeSeen = false;

    /** Never changes once seeded, so a known install time is served from memory. */
    private installAt: number | null = null;

    /** Set by the first claim: an import creates several connections at once, and only one is first. */
    private connectionClaimed = false;

    constructor(private storage: KeyValueStorage) {}

    /**
     * Whether the welcome page has done its job: something on it was pressed, it was on screen
     * long enough, or there is a connection already. Never set just for the page appearing,
     * which is what the key's name predates.
     */
    isWelcomeSeen(): Promise<boolean> {
        if (this.welcomeSeen) {
            return Promise.resolve(true);
        }
        return this.readBool(WELCOME_KEY).then(seen => this.welcomeSeen ||= seen);
    }

    markWelcomeSeen(): Promise<void> {
        if (this.welcomeSeen) {
            return Promise.resolve();
        }
        this.welcomeSeen = true;
        return this.writeValue(WELCOME_KEY, true);
    }

    isFirstBucketListed(): Promise<boolean> {
        return this.readBool(FIRST_BUCKET_KEY);
    }

    markFirstBucketListed(): Promise<void> {
        return this.writeValue(FIRST_BUCKET_KEY, Date.now());
    }

    /**
     * Whether a connection being created is the install's first, which also spends the claim so
     * the next create is not. A bucket already listed means a connection existed before this
     * flag did: someone set up before it shipped does not report their next create as the first.
     */
    async claimFirstConnection(): Promise<boolean> {
        if (this.connectionClaimed) return false;
        this.connectionClaimed = true;
        const [created, listed] = await Promise.all([this.readBool(FIRST_CONNECTION_KEY), this.isFirstBucketListed()]);
        if (created) return false;
        void this.writeValue(FIRST_CONNECTION_KEY, Date.now());
        return !listed;
    }

    getPromptState<T extends PromptPersistedState = PromptPersistedState>(id: PromptId): Promise<T> {
        return this.storage.get<unknown>(`${id}_state`)
            .catch(() => undefined)
            .then(v => {
                const state = typeof v === 'string' ? v : 'idle';
                return (VALID_STATES.includes(state) ? state : 'idle') as T;
            });
    }

    setPromptState(id: PromptId, state: PromptPersistedState): Promise<void> {
        return this.writeValue(`${id}_state`, state);
    }

    getPromptNextCheckAt(id: PromptId): Promise<number | null> {
        return this.readNumber(`${id}_next_check_at`);
    }

    setPromptNextCheckAt(id: PromptId, timestamp: number): Promise<void> {
        return this.writeValue(`${id}_next_check_at`, timestamp);
    }

    getPromptLastShownAt(id: PromptId): Promise<number | null> {
        return this.readNumber(`${id}_last_shown_at`);
    }

    setPromptLastShownAt(id: PromptId, timestamp: number): Promise<void> {
        return this.writeValue(`${id}_last_shown_at`, timestamp);
    }

    /** Reset whenever a snooze starts. */
    getPromptShownCount(id: PromptId): Promise<number> {
        return this.readNumber(`${id}_shown_count`).then(n => n ?? 0);
    }

    setPromptShownCount(id: PromptId, count: number): Promise<void> {
        return this.writeValue(`${id}_shown_count`, count);
    }

    /** Index into the snooze ladder, not a duration. */
    getPromptBackoffStep(id: PromptId): Promise<number> {
        return this.readNumber(`${id}_backoff_step`).then(n => n ?? 0);
    }

    setPromptBackoffStep(id: PromptId, step: number): Promise<void> {
        return this.writeValue(`${id}_backoff_step`, step);
    }

    getInstallAt(): Promise<number | null> {
        if (this.installAt !== null) {
            return Promise.resolve(this.installAt);
        }
        return this.readNumber(INSTALL_AT_KEY).then(at => this.installAt ??= at);
    }

    /** The install time if it was read or seeded already, null otherwise: an answer with no wait. */
    knownInstallAt(): number | null {
        return this.installAt;
    }

    setInstallAt(timestamp: number): Promise<void> {
        this.installAt = timestamp;
        return this.writeValue(INSTALL_AT_KEY, timestamp);
    }

    isConnectionsCtaDismissed(): Promise<boolean> {
        return this.readBool(CONNECTIONS_CTA_DISMISSED_KEY);
    }

    markConnectionsCtaDismissed(): Promise<void> {
        return this.writeValue(CONNECTIONS_CTA_DISMISSED_KEY, true);
    }

    private readNumber(key: string): Promise<number | null> {
        return this.storage.get<unknown>(key)
            .catch(() => undefined)
            .then(v => typeof v === 'number' ? v : null);
    }

    private readBool(key: string): Promise<boolean> {
        return this.storage.get<unknown>(key)
            .catch(() => undefined)
            .then(v => !!v);
    }

    private writeValue(key: string, value: unknown): Promise<void> {
        return this.storage.set(key, value).catch(() => undefined);
    }
}
