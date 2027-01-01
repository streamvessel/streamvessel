import { computed, DestroyRef, Injectable, signal } from '@angular/core';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { Message } from '@ag-ui/core';
import { AssistantChanges, AssistantWrite } from '../../../storage-manager/file-actions/assistant-changes.service';
import { ExplorerPanesService } from '../../../storage-manager/service/explorer-panes.service';
import { AssistantApiService } from '../api/assistant-api.service';
import { AiServiceAnswer } from '../api/assistant-api.types';
import { AssistantAgent, NoBucketOnScreen, QUEUED_MESSAGE_TAKEN, RUN_STOPPED } from '../assistant-agent';
import { AssistantFailure, errorCodeOf, isStop, runErrorFailure, runFailure, wordsFor } from '../assistant-errors';
import { AssistantPanelState } from '../assistant-panel-state.service';
import { writesOf } from '../tool-writes';
import { CONFIRM_CHANGE, ChatRow, chatRows, notRunResult, ToolCallCache } from './chat-rows';

/** How long a Stop waits for the server's `sv.stopped` before it drops the stream itself. */
export const STOP_GRACE_MS = 5_000;

/** The one tool the panel answers: the server declares it, asks it and waits for the user's answer. */

/**
 * A run still going when the tab came back is read again this often, so its answer shows once the server
 * has finished it, or it is marked interrupted.
 */
export const RESTORE_REREAD_MS = 3000;
export const RESTORE_REREADS = 10;

/**
 * The conversation: the agent's messages as rows, and what the user does with them (send, queue
 * while a run goes, stop, answer a card, try again). One per panel.
 */
@Injectable()
export class AssistantChat {
    private readonly messages = signal<Message[]>([]);
    /** Sent while a run went, not yet taken by it. */
    private readonly pending = signal<{ id: string; text: string }[]>([]);
    /** Tool calls whose arguments have all arrived. */
    private readonly ended = signal<ReadonlySet<string>>(new Set());
    readonly running = signal(false);
    readonly stopping = signal(false);
    /** The run stopped on request: the transcript says so after its last row. */
    readonly stopped = signal(false);
    /** Text the input takes back: queued messages the run ended without. */
    readonly returned = signal<string | null>(null);
    /** The restored conversation ends on a question the page left before its answer came. */
    /**
     * The last question of a restored conversation has no answer: the server reports it `interrupted`, or it
     * was `still-going` when the tab came back, which is read again until it settles.
     */
    readonly leftRun = signal<'interrupted' | 'still-going' | null>(null);
    private settling: ReturnType<typeof setTimeout> | null = null;
    /** A queued message the server refused, worded. */
    readonly notice = signal<string | null>(null);

    private readonly drawn: ToolCallCache = new Map();
    readonly rows = computed<ChatRow[]>(() =>
        chatRows(this.messages(), this.pending(), this.ended(), this.running(), this.stopped(), this.drawn));
    /** A card waits for the user's answer. */
    readonly awaitingAnswer = computed(() =>
        this.rows().some(row => row.kind === 'tool' && row.call.name === CONFIRM_CHANGE && row.call.status === 'executing'));

    /** How long a Stop waits for `sv.stopped`; a spec shortens it. */
    stopGraceMs = STOP_GRACE_MS;

    private readonly afterRun: string[] = [];
    /** A write tool's result can come in a later run than its call (after a confirmation). */
    private readonly writing = new Map<string, AssistantWrite[]>();
    private userStopped = false;
    /** Counts runs started and conversations cleared, so a thread read that began before either is dropped. */
    private edits = 0;
    private stopTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(
        private agent: AssistantAgent,
        private api: AssistantApiService,
        private state: AssistantPanelState,
        private announcer: LiveAnnouncer,
        changes: AssistantChanges,
        panes: ExplorerPanesService,
        destroyRef: DestroyRef,
    ) {
        const subscription = agent.subscribe({
            onRunInitialized: () => {
                this.edits++;
                this.running.set(true);
                this.stopped.set(false);
                this.clearLeftRun();
                this.userStopped = false;
                this.state.failure.set(null);
            },
            onMessagesChanged: ({ messages }) => this.messages.set([...messages]),
            onToolCallEndEvent: ({ event, toolCallName, toolCallArgs }) => {
                this.ended.update(ids => new Set(ids).add(event.toolCallId));
                const writes = writesOf(toolCallName, toolCallArgs);
                if (writes) this.writing.set(event.toolCallId, writes);
            },
            onToolCallResultEvent: ({ event }) => {
                const writes = this.writing.get(event.toolCallId);
                this.writing.delete(event.toolCallId);
                // A refused write changed nothing: no folder to list again.
                if (writes && !notRunResult(event.content)) changes.wrote(writes, panes.panes);
            },
            onCustomEvent: ({ event }) => {
                if (event.name === QUEUED_MESSAGE_TAKEN) {
                    const id = (event.value as { messageId?: string } | undefined)?.messageId;
                    this.pending.update(list => list.filter(item => item.id !== id));
                } else if (event.name === RUN_STOPPED) {
                    this.stopped.set(true);
                    this.clearStopTimer();
                }
            },
            onRunErrorEvent: ({ event }) => {
                if (isStop(event) || this.userStopped) return;
                const metadata = (event as { metadata?: { aiService?: AiServiceAnswer; conversationAiServiceId?: string } }).metadata;
                this.fail(runErrorFailure({
                    ...event, aiService: metadata?.aiService ?? null, conversationAiServiceId: metadata?.conversationAiServiceId ?? null,
                }));
            },
            onRunFailed: ({ error }) => {
                if (error instanceof NoBucketOnScreen || isStop(error) || this.userStopped) return;
                this.fail(runFailure(error, this.agent.retryAfterSeconds));
            },
            onRunFinalized: () => this.finished(),
        });
        this.restore();
        destroyRef.onDestroy(() => {
            this.clearLeftRun();
            subscription.unsubscribe();
            this.clearStopTimer();
            // The explorer closed with a run going: stop it rather than let it stream to nothing.
            this.abort();
        });
    }

    /** Sends a question; while a run goes, the server adds it to that run before its next AI call. */
    send(text: string): void {
        const content = text.trim();
        if (!content) return;
        this.notice.set(null);
        this.clearLeftRun();
        if (!this.running()) {
            this.ask(content);
            return;
        }
        const messageId = crypto.randomUUID();
        this.agent.queued.set(messageId, content);
        this.pending.update(list => [...list, { id: messageId, text: content }]);
        this.api.queueMessage(this.state.threadId(), messageId, content).subscribe({
            error: error => {
                this.agent.queued.delete(messageId);
                this.pending.update(list => list.filter(item => item.id !== messageId));
                const code = errorCodeOf(error);
                if (code === 'RunNotActive') {
                    // The run is finishing: the message starts the next one.
                    if (this.running()) this.afterRun.push(content); else this.ask(content);
                } else {
                    this.giveBack(content);
                    this.notice.set(code ? wordsFor(code) : 'That message could not be added to the answer. Send it once the answer is done.');
                }
            },
        });
    }

    /** Asks the server to stop after the step it is on; drops the stream if it has not stopped in time. */
    stop(): void {
        if (!this.running() || this.stopping()) return;
        this.stopping.set(true);
        this.userStopped = true;
        this.api.stopRun(this.state.threadId()).subscribe({ error: () => this.abort() });
        this.stopTimer = setTimeout(() => {
            this.stopTimer = null;
            if (this.running()) {
                this.stopped.set(true);
                this.abort();
            }
        }, this.stopGraceMs);
    }

    /** The user's answer to a card: the tool's result, then the run that carries it to the server. */
    answer(toolCallId: string, result: unknown): void {
        this.agent.addMessage({ id: crypto.randomUUID(), role: 'tool', toolCallId, content: JSON.stringify(result) });
        this.run();
    }

    /**
     * Asks again after a failure: the question is asked anew if the run got as far as answering. The server
     * refuses a changed AI service before it reads anything, so the same last message, a card's answer
     * included, is sent again.
     */
    retry(): void {
        const failure = this.state.failure();
        this.state.failure.set(null);
        if (failure?.afterStart && failure.code !== 'AiServiceChanged') this.askLastQuestion(); else this.run();
    }

    /** Asks again the question a page left unanswered, which may no longer be the last message. */
    sendAgain(): void {
        this.clearLeftRun();
        this.askLastQuestion();
    }

    /**
     * The server reads only the last message. A run that stopped partway may have left its answer or tool
     * results after the question, so the question is then added again as a new message.
     */
    private askLastQuestion(): void {
        const last = this.agent.messages.at(-1);
        if (last?.role === 'user') {
            this.run();
            return;
        }
        const question = [...this.agent.messages].reverse().find(message => message.role === 'user');
        if (question && typeof question.content === 'string') this.ask(question.content);
    }

    /** The session ended (401): the agent has sent the user to sign in; this is the button for it. */
    signIn(): void {
        this.agent.signIn();
    }

    newConversation(): void {
        this.edits++;
        this.clearLeftRun();
        this.abort();
        this.agent.setMessages([]);
        this.pending.set([]);
        this.agent.queued.clear();
        this.ended.set(new Set());
        this.stopped.set(false);
        this.notice.set(null);
        this.state.newConversation();
    }

    /**
     * A reloaded tab's conversation, as the server kept it: a card still waiting comes back answerable, and
     * a run the page left is marked interrupted. One the server keeps nothing of answers with no messages.
     * Asked only once the tab's thread has run.
     */
    private restore(reads = 0): void {
        if (!this.state.threadStored()) return;
        const threadId = this.state.threadId();
        const shown = this.agent.messages.length;
        const edits = this.edits;
        this.api.thread(threadId).subscribe({
            next: thread => {
                // Only a read nothing has overtaken fills the transcript: no run started or conversation
                // cleared since it began, and for the first, nothing shown before it.
                const overtaken = this.edits !== edits || (reads === 0 ? shown > 0 : !this.settling);
                if (overtaken || this.running() || this.state.threadId() !== threadId) return;
                this.settling = null;
                // A re-read that brings nothing new leaves the transcript as it is drawn.
                if (reads === 0 || !sameEnd(this.agent.messages, thread.messages)) this.agent.setMessages(thread.messages);
                this.leftRun.set(thread.running ? 'still-going' : thread.interrupted ? 'interrupted' : null);
                if (thread.running && reads < RESTORE_REREADS) {
                    this.settling = setTimeout(() => this.restore(reads + 1), RESTORE_REREAD_MS);
                }
            },
            error: () => {
                if (reads === 0) this.state.newConversation();
                this.settling = null;
            },
        });
    }

    private clearLeftRun(): void {
        if (this.settling) clearTimeout(this.settling);
        this.settling = null;
        this.leftRun.set(null);
    }

    private ask(content: string): void {
        this.agent.addMessage({ id: crypto.randomUUID(), role: 'user', content });
        this.run();
    }

    private run(): void {
        if (this.running()) return;
        this.agent.threadId = this.state.threadId();
        this.state.rememberThread();
        void this.agent.runAgent().catch(() => undefined);
    }

    private abort(): void {
        this.userStopped = true;
        this.agent.abortRun();
    }

    private finished(): void {
        this.running.set(false);
        this.stopping.set(false);
        this.clearStopTimer();
        // Queued and not taken: the run ended on an error or was taken over.
        const untaken = this.pending();
        if (untaken.length) {
            this.pending.set([]);
            untaken.forEach(item => this.agent.queued.delete(item.id));
            this.giveBack(untaken.map(item => item.text).join('\n\n'));
        }
        this.announce();
        const next = this.afterRun.splice(0);
        if (next.length) {
            // On the next turn: the agent is still closing this run. The server reads only the last message,
            // so several go as one.
            setTimeout(() => this.ask(next.join('\n\n')));
        }
    }

    private announce(): void {
        if (this.stopped()) {
            void this.announcer.announce('Stopped.');
        } else if (this.awaitingAnswer()) {
            void this.announcer.announce('The assistant needs your confirmation.');
        } else if (!this.state.failure()) {
            void this.announcer.announce('Answer finished.');
        }
    }

    private giveBack(text: string): void {
        const already = this.returned();
        this.returned.set(already ? `${already}\n\n${text}` : text);
    }

    private clearStopTimer(): void {
        if (this.stopTimer) clearTimeout(this.stopTimer);
        this.stopTimer = null;
    }

    private fail(failure: AssistantFailure): void {
        this.state.failure.set(failure);
        if (failure.code === 'AiServiceRequired') {
            this.state.loadAiServices();
        }
    }
}

/** Two transcripts with as many messages and the same last one, as the server keeps a thread. */
function sameEnd(a: readonly Message[], b: readonly Message[]): boolean {
    return a.length === b.length && JSON.stringify(a.at(-1)) === JSON.stringify(b.at(-1));
}
