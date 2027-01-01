import { EnvironmentProviders, Provider } from '@angular/core';
import { HttpXsrfTokenExtractor, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BaseEvent, EventType, RunAgentInput } from '@ag-ui/core';
import { MessageService } from 'primeng/api';
import { of } from 'rxjs';
import { AuthService } from '../../../service/auth.service';
import { DynamicS3ConnectionService } from '../../storage-manager/service/dynamic-s3-connection.service';
import { ExplorerPanesService } from '../../storage-manager/service/explorer-panes.service';
import { FolderOpener } from '../../storage-manager/service/folder-opener.service';
import { ExplorerToolbarSlotRegistry } from '../../storage-manager/service/explorer-toolbar-slot-registry.service';
import { KeyValueStorage } from '../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../service/runtime/testing/fake-key-value-storage';
import { AiService, BucketPermission } from './api/assistant-api.types';

/** Waits, 20 ms at a time and at most 2 s, until `done` holds. */
/** Waits up to 2 s for `done`, and fails the spec if it never comes: a wait that times out is no pass. */
export async function waitUntil(done: () => unknown): Promise<void> {
    for (let i = 0; i < 100; i++) {
        if (done()) return;
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    if (!done()) throw new Error(`waitUntil timed out: ${done.toString()}`);
}

export function sseResponse(events: BaseEvent[], everyMs = 0): Response {
    const encoder = new TextEncoder();
    let next = 0;
    const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
            if (next >= events.length) {
                controller.close();
                return;
            }
            if (everyMs) await new Promise(resolve => setTimeout(resolve, everyMs));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(events[next++])}\n\n`));
        },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** A response whose events the spec sends when it likes, and ends when it likes. */
export interface OpenStream {
    response: Response;
    send(...events: BaseEvent[]): void;
    end(): void;
}

/** A response body the spec writes to; like fetch's, it fails when the run's signal aborts. */
export function openStream(signal?: AbortSignal | null): OpenStream {
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: c => { controller = c; } });
    signal?.addEventListener('abort', () => controller.error(new DOMException('The run was aborted.', 'AbortError')));
    return {
        response: new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
        send: (...events) => events.forEach(event => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))),
        end: () => controller.close(),
    };
}

/** A run that answers `deltas` as one streamed text message. */
export function textRun(input: RunAgentInput, deltas: string[], messageId = 'answer-1'): BaseEvent[] {
    const { threadId, runId } = input;
    return [
        { type: EventType.RUN_STARTED, threadId, runId } as BaseEvent,
        { type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' } as BaseEvent,
        ...deltas.map(delta => ({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta }) as BaseEvent),
        { type: EventType.TEXT_MESSAGE_END, messageId } as BaseEvent,
        { type: EventType.RUN_FINISHED, threadId, runId } as BaseEvent,
    ];
}

/** The run a fake `fetch` was asked for. */
export function runInput(init: RequestInit): RunAgentInput {
    return JSON.parse(init.body as string) as RunAgentInput;
}

/** The explorer a panel spec stands in: one pane, one connection, a folder and a selection. */
export interface FakeExplorer {
    connectionId: string;
    connectionName: string;
    bucket: string | null;
    /** The folder on screen, as the explorer holds it: an absolute id, inside the scope. */
    prefix: string;
    /** Selected items' ids, absolute like every `ExplorerItem.id`. */
    selected: string[];
    /** A scoped connection's root, as `ConnectionScope.rootPrefix`. */
    rootPrefix?: string;
    connector?: string;
    /** `ConnectionScope.accountConnection`; true unless set. */
    onAccount?: boolean;
    owned?: boolean;
    /** Whether a new pane fits beside the others (`ExplorerPanesService.canAdd`); true unless set. */
    canAddPane?: boolean;
    /** What the panel asked the explorer to open, as `FolderOpener.open` was called. */
    opened?: { connectionId: string; bucket: string; folder: string; pane?: string; reveal?: string; view?: true }[];
}

export function fakeExplorer(overrides: Partial<FakeExplorer> = {}): FakeExplorer {
    return { connectionId: 'c-1', connectionName: 'Main', bucket: 'photos', prefix: '2024/', selected: [], opened: [], ...overrides };
}

/** Providers the panel's module reads from its host: the explorer's services and the session's. */
export function assistantHostProviders(explorer: FakeExplorer): (Provider | EnvironmentProviders)[] {
    // Each spec is a new tab: no conversation kept from the one before.
    sessionStorage.removeItem('assistant_thread_id');
    return [
        // Fresh per spec: no size kept from the one before.
        { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: HttpXsrfTokenExtractor, useValue: { getToken: () => 'token' } },
        { provide: AuthService, useValue: { login: () => undefined } },
        MessageService,
        {
            // A connection the user has is opened; one named "gone" is not among them.
            provide: FolderOpener, useValue: {
                open: (connectionId: string, bucket: string, folder: string,
                       options: { pane?: string; reveal?: { id: string; view?: boolean } } = {}) => {
                    if (connectionId === 'gone') return of('connectionGone');
                    // The item revealed is recorded where it is not the folder itself, and view where asked.
                    explorer.opened?.push({ connectionId, bucket, folder, pane: options.pane,
                        ...(options.reveal && options.reveal.id !== folder ? { reveal: options.reveal.id } : {}),
                        ...(options.reveal?.view ? { view: true as const } : {}) });
                    return of('opened');
                },
            },
        },
        {
            provide: ExplorerPanesService, useValue: {
                get focusedId() { return 'pane-1'; },
                get canAdd() { return explorer.canAddPane ?? true; },
                get panes() {
                    return [{
                        id: 'pane-1', prefix: explorer.prefix,
                        storageDescriptor: explorer.bucket
                            ? { connectionId: explorer.connectionId, rootId: explorer.bucket, connector: explorer.connector, rootPrefix: explorer.rootPrefix,
                                accountConnection: explorer.onAccount ?? true }
                            : null,
                    }];
                },
            },
        },
        {
            provide: ExplorerToolbarSlotRegistry, useValue: {
                selectionCount: () => explorer.selected.length,
                actionTargetFor: () => ({
                    rows: () => explorer.selected.map(id => ({ item: { id } })),
                    destination: () => null,
                }),
            },
        },
        {
            provide: DynamicS3ConnectionService, useValue: {
                getConnections: () => of([{
                    connectionId: explorer.connectionId, connectionName: explorer.connectionName,
                    owned: explorer.owned ?? true, connector: explorer.connector,
                }]),
            },
        },
    ];
}

/** Answers the reads a panel makes as it opens. */
export function answerPanelReads(http: HttpTestingController, aiServices: AiService[] = [AI_SERVICE]): void {
    http.match(request => request.url.endsWith('/api/assistant/ai-services') && request.method === 'GET')
        .forEach(request => request.flush(aiServices));
    answerThread(http);
}

/** Answers the settings' read of the buckets the assistant may read. */
export function answerBucketPermissions(http: HTTPTestingControllerLike, permissions: BucketPermission[] = []): void {
    http.match(request => request.url.endsWith('/api/assistant/bucket-permissions') && request.method === 'GET')
        .forEach(request => request.flush(permissions));
}

/** Answers the read of the tab's conversation a chat makes as it starts: by default, the server knows none. */
export function answerThread(http: HTTPTestingControllerLike, thread: object | null = null): void {
    http.match(request => /\/api\/assistant\/threads\/[^/]+$/.test(request.url) && request.method === 'GET')
        .forEach(request => thread
            ? request.flush(thread)
            : request.flush({ httpStatus: 404, message: 'x' }, { status: 404, statusText: 'Not Found' }));
}

type HTTPTestingControllerLike = Pick<HttpTestingController, 'match'>;

export const AI_SERVICE: AiService = {
    id: 'ai-1', kind: 'ANTHROPIC', name: 'Work', baseUrl: null, model: 'a-model', isDefault: true,
    createdAt: '2026-12-01T00:00:00Z',
};

/** Cards as the server sends them (`backend/docs/openapi/assistant.json`, `ConfirmChangeArgs`). */
export const READ_CARD = {
    confirmationId: 'c1', toolCallId: 't1', kind: 'READ', tone: 'INFO',
    title: [{ text: 'Let the assistant read ' }, { value: 'photos', place: { connectionId: 'c-1', bucket: 'photos', path: '' } }, { text: '?' }],
    lines: [[{ text: 'File names and contents it reads there are sent to ' }, { value: 'Work (Claude) · Anthropic' }, { text: '.' }],
        [{ text: 'Asked once for this bucket. You can stop it in settings, but what was sent stays sent.' }]],
    choices: [{ id: 'ALLOW', label: 'Allow reading', style: 'PRIMARY', answered: 'Allowed: the assistant may read photos.' },
        { id: 'DENY', label: 'Don\'t allow', style: 'PLAIN', answered: 'Not allowed. Nothing was read.' }],
};

export const COPY_CARD = {
    confirmationId: 'c2', toolCallId: 't2', kind: 'COPY', tone: 'DANGER',
    title: [{ text: 'Copy 1 file from ' }, { value: 'private' }, { text: ' to ' }, { value: 'public-site' }, { text: '?' }],
    lines: [[{ text: 'Anyone on the internet can open files in ' }, { value: 'public-site' }, { text: '.' }],
        [{ text: 'The assistant may not read ' }, { value: 'private' }, { text: '. Once these files are in ' }, { value: 'public-site' },
            { text: ', it can read them and send them to ' }, { value: 'Work (Claude) · Anthropic' }, { text: '.' }]],
    list: { items: [{ value: 'passport.pdf', place: { connectionId: 'c-1', bucket: 'private', path: 'passport.pdf' } }], more: 0 },
    choices: [{ id: 'ALLOW', label: 'Copy', style: 'DANGER', answered: 'Allowed: copy to public-site.' },
        { id: 'DENY', label: 'Don\'t copy', style: 'PLAIN', answered: 'Not copied.' }],
};

export const DELETE_CARD = {
    confirmationId: 'c3', toolCallId: 't3', kind: 'DELETE', tone: 'DANGER',
    title: [{ text: 'Delete 8 folders from ' }, { value: 'app-logs' }, { text: '?' }],
    lines: [[{ text: 'Deleted files cannot be brought back.', weight: 'STRONG' }],
        [{ text: 'This bucket keeps no old versions of files.', weight: 'MUTED' }]],
    facts: [{ label: '', value: '6,400 files · 12.8 GB' }],
    list: { items: [{ value: 'logs/2026-01/', place: { connectionId: 'c-1', bucket: 'app-logs', path: 'logs/2026-01/' } }], more: 7 },
    offers: [{
        type: 'TURN_ON_VERSIONING', connectionId: 'c-1', bucket: 'app-logs', answered: [{ text: 'Allowed: delete 8 folders.' }],
    }],
    choices: [{
        id: 'ALLOW', label: 'Delete', style: 'DANGER', answered: 'Allowed: delete 8 folders from app-logs.',
        answeredParts: [
            { text: 'Allowed: delete 8 folders from ' },
            { value: 'app-logs', place: { connectionId: 'c-1', bucket: 'app-logs', path: '' } },
            { text: '.' },
        ],
    },
        { id: 'DENY', label: 'Don\'t delete', style: 'PLAIN', answered: 'Not deleted. Nothing was changed.' }],
    footnote: [{ text: 'Covers the other deletes in ' }, { value: 'app-logs', place: { connectionId: 'c-1', bucket: 'app-logs', path: '' } },
        { text: ' for this request. Your next message asks again.' }],
};

/** A storage class card as the server words it. */
export const STORAGE_CLASS_CARD = {
    confirmationId: 'c4', toolCallId: 't4', kind: 'STORAGE_CLASS', tone: 'WARN',
    title: [{ text: 'Change the storage class of 1 file in ' }, { value: 'photos', place: { connectionId: 'c-1', bucket: 'photos', path: '' } },
        { text: '?' }],
    lines: [[{ text: 'This can change how fast this file opens and what your storage provider charges.', weight: 'STRONG' }],
        [{ text: 'In some storage classes a file must be restored before it opens, which can take hours. Your provider may also '
            + 'charge to read files, or to change or delete them early.', weight: 'MUTED' }]],
    facts: [{ label: 'Storage class', value: 'STANDARD → GLACIER' }],
    list: { items: [{ value: 'a.jpg', place: { connectionId: 'c-1', bucket: 'photos', path: 'a.jpg' } }], more: 0 },
    choices: [{ id: 'ALLOW', label: 'Change storage class', style: 'PRIMARY', answered: 'Allowed: change 1 file to GLACIER.' },
        { id: 'DENY', label: 'Keep current class', style: 'PLAIN', answered: 'Kept the current class.' }],
    footnote: [{ text: 'Covers the other storage class changes in ' }, { value: 'photos', place: { connectionId: 'c-1', bucket: 'photos', path: '' } },
        { text: ' for this request. Your next message asks again.' }],
    storageClass: { from: 'STANDARD', to: 'GLACIER' },
};
