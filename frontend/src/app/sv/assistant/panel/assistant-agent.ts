import { NgZone } from '@angular/core';
import { HttpAgent, HttpAgentConfig } from '@ag-ui/client';
import { BaseEvent, EventType, RunAgentInput } from '@ag-ui/core';
import { catchError, concatMap, defer, finalize, from, Observable, throwError } from 'rxjs';
import { AssistantForwardedProps } from './api/assistant-api.types';
import { pacedIntoZone } from './paced-into-zone';

/** What the agent needs from the app, kept apart so a spec can stand in for it. */
export abstract class AssistantSession {
    /** What proves the user to the server, read again for every run: it can change while the panel is open. */
    abstract headers(): Record<string, string>;
    /** The backend refused the session (401): send the user to sign in, as the interceptors do. */
    abstract signIn(): void;
}

/** What goes with each run: the explorer's view and the AI service; null while no bucket is open. */
export type ForwardedPropsSource = () => AssistantForwardedProps | null;

/** A run asked for with no bucket on screen: the server requires `forwardedProps.explorer`. */
export class NoBucketOnScreen extends Error {
    constructor() {
        super('Open a bucket to ask the assistant about it.');
        this.name = 'NoBucketOnScreen';
    }
}

/**
 * `HttpAgent` calls `fetch`, not `HttpClient`, so no interceptor sees a run: the session's headers
 * and the 401 sign-in are done here. The stream is read outside the Angular zone (`pacedIntoZone`).
 */
/** The server's CUSTOM event: the run took a message queued while it was going (`value.messageId`). */
export const QUEUED_MESSAGE_TAKEN = 'sv.queued_message_taken';
/** The server's CUSTOM event: the run stopped on request, and RUN_FINISHED follows. */
export const RUN_STOPPED = 'sv.stopped';

export class AssistantAgent extends HttpAgent {
    /**
     * Messages queued while a run goes, by id. When the run takes one, it goes into the stream as a
     * user message there: a run applies events to its own copy of the messages, which would drop
     * one added beside it.
     */
    readonly queued = new Map<string, string>();
    /** The last answer's Retry-After in seconds (the server sends it with every 429), else null. */
    retryAfterSeconds: number | null = null;

    /** What the last run sent: an answer to its confirmation goes with it, wherever the explorer is now. */
    private sentWith: AssistantForwardedProps | null = null;

    constructor(
        private readonly zone: NgZone,
        private readonly session: AssistantSession,
        private readonly config: HttpAgentConfig,
        private readonly forwardedProps: ForwardedPropsSource,
    ) {
        super(config);
    }

    override run(input: RunAgentInput): Observable<BaseEvent> {
        const answering = input.messages.at(-1)?.role === 'tool';
        const props = answering && this.sentWith ? this.sentWith : this.forwardedProps();
        if (!props) {
            return throwError(() => new NoBucketOnScreen());
        }
        this.sentWith = props;
        const sent: RunAgentInput = { ...input, forwardedProps: { ...input.forwardedProps, ...props } };
        return defer(() => {
            this.headers = { ...this.config.headers, ...this.session.headers() };
            // HttpAgent's error carries the status and body, not the headers.
            const fetchOnce = this.fetch;
            this.fetch = async (url, init) => {
                const response = await fetchOnce(url, init);
                const retryAfter = response.headers.get('Retry-After');
                this.retryAfterSeconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : null;
                return response;
            };
            return super.run(sent).pipe(finalize(() => this.fetch = fetchOnce));
        }).pipe(
            catchError(error => {
                if ((error as { status?: number })?.status === 401) {
                    this.signIn();
                }
                return throwError(() => error);
            }),
            concatMap(event => from(this.withQueuedMessage(event))),
            pacedIntoZone(this.zone, mergeDeltas),
        );
    }

    /** Sends the user to sign in, inside the zone wherever it is called from. */
    signIn(): void {
        this.zone.run(() => this.session.signIn());
    }

    private withQueuedMessage(event: BaseEvent): BaseEvent[] {
        if (event.type !== EventType.CUSTOM || (event as { name?: string }).name !== QUEUED_MESSAGE_TAKEN) return [event];
        const messageId = (event as { value?: { messageId?: string } }).value?.messageId;
        const text = messageId ? this.queued.get(messageId) : undefined;
        if (!text) return [event];
        this.queued.delete(messageId);
        return [
            event,
            { type: EventType.TEXT_MESSAGE_START, messageId, role: 'user' } as BaseEvent,
            { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: text } as BaseEvent,
            { type: EventType.TEXT_MESSAGE_END, messageId } as BaseEvent,
        ];
    }

    protected override requestInit(input: RunAgentInput): RequestInit {
        // On web the server is the page's origin, so the session cookie goes. The desktop app's page has
        // another, so no cookie does: its token is in the headers.
        return { ...super.requestInit(input), credentials: 'same-origin' };
    }

    override clone(): AssistantAgent {
        const copy = new AssistantAgent(this.zone, this.session, this.config, this.forwardedProps);
        copy.threadId = this.threadId;
        copy.messages = structuredClone(this.messages);
        copy.state = structuredClone(this.state);
        copy.sentWith = this.sentWith;
        return copy;
    }
}

/** Folds consecutive text and tool-argument deltas of one message or call into one event. */
const DELTA_OWNER: Partial<Record<EventType, string>> = {
    [EventType.TEXT_MESSAGE_CONTENT]: 'messageId',
    [EventType.TOOL_CALL_ARGS]: 'toolCallId',
};

type Delta = BaseEvent & Record<string, string>;

export function mergeDeltas(events: BaseEvent[]): BaseEvent[] {
    const merged: BaseEvent[] = [];
    for (const event of events as Delta[]) {
        const last = merged[merged.length - 1] as Delta | undefined;
        const owner = DELTA_OWNER[event.type];
        if (owner && last?.type === event.type && last[owner] === event[owner]) {
            merged[merged.length - 1] = { ...last, delta: last['delta'] + event['delta'] };
        } else {
            merged.push(event);
        }
    }
    return merged;
}
