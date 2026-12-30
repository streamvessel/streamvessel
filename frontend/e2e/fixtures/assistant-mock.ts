import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';

/** `backend/docs/openapi/assistant.json`; the agent route answers server-sent events from `answer`. */

export interface MockAiService {
    id: string;
    kind: 'ANTHROPIC' | 'OPENAI' | 'OPENAI_COMPATIBLE';
    name: string;
    baseUrl: string | null;
    model: string;
    isDefault: boolean;
    createdAt: string;
    /** The key's last four characters, written on save (the server's `ApiKeyHint`). */
    keyHint?: string | null;
    keySavedAt?: string | null;
}

/** What the server answers of a key sent on save, never the key; which keys get no hint is the server's to test. */
function keyFields(body: { apiKey?: string } | null): Partial<MockAiService> {
    const key = body?.apiKey?.trim();
    return key ? { keyHint: key.slice(-4), keySavedAt: new Date().toISOString() } : {};
}

export interface MockAssistantRun {
    headers: Record<string, string>;
    body: {
        threadId: string;
        runId: string;
        messages: { role: string; content?: unknown; toolCallId?: string }[];
        forwardedProps: { aiServiceId?: string | null; explorer: { connectionId: string; bucket: string; prefix?: string; selectedKeys?: string[] } };
    };
}

/** What one run answers: AG-UI events, or an HTTP error before the stream. */
export type MockRunAnswer = { events: object[] } | { status: number; body: object };

export class MockAssistant {
    aiServices: MockAiService[] = [];
    consents: { id: string; connectionId: string; bucket: string; createdAt: string }[] = [];
    /** By `connectionId|bucket`; absent reads as NEVER_ON. */
    readonly versioning = new Map<string, 'ON' | 'SUSPENDED' | 'NEVER_ON' | 'NOT_SUPPORTED'>();
    /**
     * The owner's facts GET /versioning adds beside the status, by `connectionId|bucket`, as a
     * current the server answers them. Absent answers the status alone, as a backend from before deleted files did.
     */
    readonly versioningFacts = new Map<string, Record<string, unknown>>();

    readonly runs: MockAssistantRun[] = [];
    readonly aiServiceRequests: { method: string; body: unknown }[] = [];
    /** What POST /ai-services/models answers: the AI service's own list, empty until a spec sets one. */
    accountModels: { id: string; displayName?: string; createdAt?: string }[] = [];
    /** Each list asked for, without its key. */
    readonly modelListRequests: unknown[] = [];
    readonly consentRequests: unknown[] = [];
    readonly versioningChanges: { connectionId: string; bucket: string | null; body: unknown }[] = [];
    /** The owner's open requests (GET /versioning-requests); turning versioning on answers a bucket's. */
    openRequests: { id: string; connectionId: string; bucket: string; requesterEmail: string | null; sentAt: string }[] = [];
    readonly dismissed: string[] = [];
    /** What GET /threads/{id} answers, by thread; any other has no messages, as the server answers one it keeps nothing of. */
    readonly threads = new Map<string, { running: boolean; interrupted: boolean; messages: object[] }>();

    /** Answers each run; the default says one sentence. It may wait, as a run does while it works. */
    answer: (run: MockAssistantRun['body'], index: number) => MockRunAnswer | Promise<MockRunAnswer> =
        run => ({ events: textAnswer(run, 'Done.') });

    seedAiService(overrides: Partial<MockAiService> = {}): MockAiService {
        const service: MockAiService = {
            id: randomUUID(), kind: 'ANTHROPIC', name: 'Work', baseUrl: null, model: 'test-model',
            isDefault: this.aiServices.length === 0, createdAt: new Date().toISOString(), ...overrides,
        };
        this.aiServices.push(service);
        return service;
    }
}

type RunIds = { threadId: string; runId: string };

/** `events` between RUN_STARTED and RUN_FINISHED. */
function framed(run: RunIds, ...events: object[]): object[] {
    return [
        { type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId },
        ...events,
        { type: 'RUN_FINISHED', threadId: run.threadId, runId: run.runId },
    ];
}

export function textAnswer(run: RunIds, text: string, messageId = randomUUID()): object[] {
    return framed(run,
        { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' },
        { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: text },
        { type: 'TEXT_MESSAGE_END', messageId });
}

/** A run that stops for the user's confirmation, as the server ends it. */
export function confirmAnswer(run: RunIds, args: object, toolCallId: string = randomUUID()): object[] {
    return framed(run,
        { type: 'TOOL_CALL_START', toolCallId, toolCallName: 'confirm_change' },
        { type: 'TOOL_CALL_ARGS', toolCallId, delta: JSON.stringify(args) },
        { type: 'TOOL_CALL_END', toolCallId });
}

/** A request body without its write-only key, as the backend keeps and answers it. */
function withoutKey(body: Record<string, unknown>): Record<string, unknown> {
    const copy = { ...body };
    delete copy['apiKey'];
    return copy;
}

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

/** AG-UI events as the server streams them. */
export const sse = (events: object[]) => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');

export async function installAssistantRoutes(target: Pick<Page, 'route'>, mock: () => MockAssistant): Promise<void> {
    await target.route(/\/be\/api\/assistant\/ai-services(\/[^/?]+)?(\/test)?(\?|$)/, async (route, request) => {
        const assistant = mock();
        const [, idPart, test] = /\/ai-services(\/[^/?]+)?(\/test)?/.exec(new URL(request.url()).pathname)!;
        const id = idPart?.slice(1);
        if (test) {
            return route.fulfill(json({ toolsSupported: true, model: assistant.aiServices.find(s => s.id === id)?.model ?? 'test-model' }));
        }
        const method = request.method();
        if (id === 'models' && method === 'POST') {
            assistant.modelListRequests.push(withoutKey(request.postDataJSON?.() ?? {}));
            return route.fulfill(json({ source: 'AI_SERVICE', models: assistant.accountModels }));
        }
        if (method === 'GET') return route.fulfill(json(assistant.aiServices));
        const body = request.postDataJSON?.() ?? null;
        assistant.aiServiceRequests.push({ method, body });
        if (method === 'POST') {
            const rest = withoutKey(body) as Partial<MockAiService>;
            const created = assistant.seedAiService({ ...rest, ...keyFields(body), baseUrl: rest.baseUrl ?? null });
            if (rest.isDefault) assistant.aiServices.forEach(s => s.isDefault = s.id === created.id);
            return route.fulfill(json(created, 201));
        }
        const index = assistant.aiServices.findIndex(s => s.id === id);
        if (index < 0) return route.fulfill(json({ httpStatus: 404, message: 'Not found' }, 404));
        if (method === 'DELETE') {
            assistant.aiServices.splice(index, 1);
            return route.fulfill({ status: 204 });
        }
        assistant.aiServices[index] = { ...assistant.aiServices[index], ...(withoutKey(body) as Partial<MockAiService>), ...keyFields(body) };
        return route.fulfill(json(assistant.aiServices[index]));
    });

    await target.route(/\/be\/api\/assistant\/agent(\?|$)/, async (route, request) => {
        const assistant = mock();
        const run: MockAssistantRun = { headers: request.headers(), body: request.postDataJSON() };
        assistant.runs.push(run);
        const answer = await assistant.answer(run.body, assistant.runs.length - 1);
        if ('status' in answer) return route.fulfill(json(answer.body, answer.status));
        return route.fulfill({
            status: 200,
            headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' },
            body: sse(answer.events),
        });
    });

    await target.route(/\/be\/api\/assistant\/threads\/[^/?]+(\?|$)/, async (route, request) => {
        const threadId = decodeURIComponent(new URL(request.url()).pathname.split('/').pop()!);
        const thread = mock().threads.get(threadId);
        return route.fulfill(json({ threadId, ...(thread ?? { running: false, interrupted: false, messages: [] }) }));
    });

    // Queueing and stopping are unit-tested (assistant-chat.service.spec.ts); here they are only answered.
    await target.route(/\/be\/api\/assistant\/threads\/[^/?]+\/(messages|stop)(\?|$)/, route =>
        route.fulfill(route.request().url().includes('/stop') ? { status: 202 } : json({ queued: true }, 202)));

    await target.route(/\/be\/api\/assistant\/consents(\/[^/?]+)?(\?|$)/, async (route, request) => {
        const assistant = mock();
        const method = request.method();
        if (method === 'GET') return route.fulfill(json(assistant.consents));
        if (method === 'DELETE') {
            const id = new URL(request.url()).pathname.split('/').pop();
            assistant.consents = assistant.consents.filter(consent => consent.id !== id);
            return route.fulfill({ status: 204 });
        }
        const body = request.postDataJSON();
        assistant.consentRequests.push(body);
        const existing = assistant.consents.find(c => c.connectionId === body.connectionId && c.bucket === body.bucket);
        const consent = existing ?? { id: randomUUID(), connectionId: body.connectionId, bucket: body.bucket, createdAt: new Date().toISOString() };
        if (!existing) assistant.consents.push(consent);
        return route.fulfill(json(consent));
    });

    await target.route(/\/be\/api\/assistant\/versioning-requests(\/[^/?]+\/dismiss)?(\?|$)/, async (route, request) => {
        const assistant = mock();
        const dismiss = /\/versioning-requests\/([^/?]+)\/dismiss/.exec(request.url());
        if (dismiss) {
            assistant.dismissed.push(dismiss[1]);
            assistant.openRequests = assistant.openRequests.filter(open => open.id !== dismiss[1]);
            return route.fulfill({ status: 204 });
        }
        if (request.method() === 'GET') return route.fulfill(json(assistant.openRequests));
        return route.fulfill(json({ sentAt: '2026-12-15T10:00:00Z' }));
    });

    await target.route(/\/be\/api\/s3\/connections\/[^/?]+\/versioning(\?|$)/, async (route, request) => {
        const assistant = mock();
        const url = new URL(request.url());
        const connectionId = url.pathname.split('/').at(-2)!;
        const bucket = url.searchParams.get('bucket');
        const key = `${connectionId}|${bucket}`;
        if (request.method() === 'GET') {
            return route.fulfill(json({ ...assistant.versioningFacts.get(key), status: assistant.versioning.get(key) ?? 'NEVER_ON' }));
        }
        const body = request.postDataJSON();
        assistant.versioningChanges.push({ connectionId, bucket, body });
        assistant.versioning.set(key, 'ON');
        assistant.openRequests = assistant.openRequests.filter(open => open.connectionId !== connectionId || open.bucket !== bucket);
        return route.fulfill(json({
            status: 'ON',
            oldVersionExpiry: body.expireOldVersionsAfterDays ? 'EXPIRES' : 'UNCHANGED',
            expireOldVersionsAfterDays: body.expireOldVersionsAfterDays,
        }));
    });
}
