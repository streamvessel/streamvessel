import { computed, Injectable, signal } from '@angular/core';
import { catchError, concat, map, Observable, of, tap, toArray } from 'rxjs';
import { AssistantApiService } from './api/assistant-api.service';
import { AiService, Consent, Versioning } from './api/assistant-api.types';
import { AssistantFailure } from './assistant-errors';

/** How long a bucket's versioning state is trusted before it is read again, as the server caches it. */
const VERSIONING_TTL_MS = 60_000;

const THREAD_KEY = 'assistant_thread_id';

function storedThreadId(): string | null {
    try {
        return sessionStorage.getItem(THREAD_KEY);
    } catch {
        return null;
    }
}

function storeThreadId(threadId: string | null): void {
    try {
        if (threadId) sessionStorage.setItem(THREAD_KEY, threadId); else sessionStorage.removeItem(THREAD_KEY);
    } catch {
        // A tab without storage starts a new conversation on reload.
    }
}

/** One per panel (`AssistantPanelModule`). */
@Injectable()
export class AssistantPanelState {

    readonly view = signal<'chat' | 'settings'>('chat');
    /** Raised to put the focus in the message box, where the control that had it is gone. */
    readonly inputFocusRequests = signal(0);
    /**
     * Kept for the tab once it has sent something, so a reload finds its conversation at the server
     * (`AssistantChat.restore`); a thread that never ran is no one the server knows.
     */
    readonly threadId = signal<string>(storedThreadId() ?? crypto.randomUUID());
    readonly threadStored = signal(storedThreadId() !== null);
    readonly failure = signal<AssistantFailure | null>(null);

    /** Null until read. */
    readonly aiServices = signal<AiService[] | null>(null);
    readonly aiServicesFailed = signal(false);
    /** The AI service the next run uses; null is the default. */
    readonly chosenAiServiceId = signal<string | null>(null);
    readonly consents = signal<Consent[]>([]);

    readonly needsAiService = computed(() => this.aiServices()?.length === 0);

    private readonly versioningRead = new Map<string, { at: number; status: Versioning | null }>();

    constructor(private api: AssistantApiService) {
    }

    /** The thread has run: a reload asks the server for it. */
    rememberThread(): void {
        if (this.threadStored()) return;
        storeThreadId(this.threadId());
        this.threadStored.set(true);
    }

    /** The run's AI service: the one chosen if it still exists, else the default (null). */
    aiServiceForRun(): string | null {
        const chosen = this.chosenAiServiceId();
        return chosen && this.aiServices()?.some(service => service.id === chosen) ? chosen : null;
    }

    loadAiServices(): void {
        this.aiServicesFailed.set(false);
        this.api.aiServices().subscribe({
            next: services => this.aiServices.set(services),
            error: () => this.aiServicesFailed.set(true),
        });
    }

    loadConsents(): void {
        this.api.consents().pipe(catchError(() => of(null))).subscribe(consents => {
            if (consents) this.consents.set(consents);
        });
    }

    consentFor(connectionId: string, bucket: string): Consent | null {
        return this.consents().find(consent => consent.connectionId === connectionId && consent.bucket === bucket) ?? null;
    }

    /** Stores "Don't ask again" for each bucket, then answers the stored consents. */
    addConsents(confirmationId: string, places: { connectionId: string; bucket: string }[]): Observable<Consent[]> {
        return concat(...places.map(place => this.api.addConsent(confirmationId, place.connectionId, place.bucket))).pipe(
            toArray(),
            tap(stored => this.consents.update(list => [...list.filter(c => !stored.some(s => s.id === c.id)), ...stored])),
        );
    }

    removeConsent(consent: Consent): Observable<void> {
        return this.api.deleteConsent(consent.id).pipe(
            tap(() => this.consents.update(list => list.filter(c => c.id !== consent.id))));
    }

    /** The bucket's live versioning state (the server reads it again at most every minute too); null when unread. */
    versioning(connectionId: string, bucket: string): Observable<Versioning | null> {
        const key = `${connectionId}|${bucket}`;
        const known = this.versioningRead.get(key);
        if (known && Date.now() - known.at < VERSIONING_TTL_MS) {
            return of(known.status);
        }
        return this.api.versioning(connectionId, bucket).pipe(
            map(answer => answer.status),
            catchError(() => of(null)),
            tap(status => this.versioningRead.set(key, { at: Date.now(), status })),
        );
    }

    forgetVersioning(connectionId: string, bucket: string): void {
        this.versioningRead.delete(`${connectionId}|${bucket}`);
    }

    newConversation(): void {
        this.threadId.set(crypto.randomUUID());
        storeThreadId(null);
        this.threadStored.set(false);
        this.failure.set(null);
        this.view.set('chat');
    }

    /** Back to the chat with the focus in its message box, as after saving a service that passed its test. */
    showChatForInput(): void {
        this.view.set('chat');
        this.inputFocusRequests.update(count => count + 1);
    }
}
