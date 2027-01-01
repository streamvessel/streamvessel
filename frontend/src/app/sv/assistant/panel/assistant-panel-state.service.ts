import { computed, Injectable, signal } from '@angular/core';
import { AssistantApiService } from './api/assistant-api.service';
import { AiService } from './api/assistant-api.types';
import { AssistantFailure } from './assistant-errors';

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

    readonly needsAiService = computed(() => this.aiServices()?.length === 0);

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
