import { TestBed } from '@angular/core/testing';
import { HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { BaseEvent, EventType, RunAgentInput } from '@ag-ui/core';
import { vi } from 'vitest';
import { AssistantAgent, QUEUED_MESSAGE_TAKEN, RUN_STOPPED } from '../assistant-agent';
import { AssistantPanelModule } from '../assistant-panel.module';
import { AssistantPanelState } from '../assistant-panel-state.service';
import { answerThread, assistantHostProviders, fakeExplorer, OpenStream, openStream, runInput, waitUntil } from '../assistant-testing';
import { AssistantChat, RESTORE_REREAD_MS } from './assistant-chat.service';
import { AssistantChanges } from '../../../storage-manager/file-actions/assistant-changes.service';

describe('AssistantChat', () => {
    let chat: AssistantChat;
    let agent: AssistantAgent;
    let http: HttpTestingController;
    let streams: OpenStream[];
    let runs: RunAgentInput[];
    let announced: string[];

    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [AssistantPanelModule], providers: assistantHostProviders(fakeExplorer()) });
        chat = TestBed.inject(AssistantChat);
        agent = TestBed.inject(AssistantAgent);
        http = TestBed.inject(HttpTestingController);
        answerThread(http);
        streams = [];
        runs = [];
        announced = [];
        vi.spyOn(TestBed.inject(LiveAnnouncer), 'announce').mockImplementation(async (message: string) => { announced.push(message); });
        agent.fetch = async (_url, init) => {
            runs.push(runInput(init));
            const stream = openStream(init.signal);
            streams.push(stream);
            return stream.response;
        };
    });

    afterEach(() => http.verify());

    const thread = () => TestBed.inject(AssistantPanelState).threadId();
    const started = (run: RunAgentInput): BaseEvent => ({ type: EventType.RUN_STARTED, threadId: run.threadId, runId: run.runId } as BaseEvent);
    const finished = (run: RunAgentInput): BaseEvent => ({ type: EventType.RUN_FINISHED, threadId: run.threadId, runId: run.runId } as BaseEvent);
    const text = (messageId: string, delta: string): BaseEvent[] => [
        { type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' } as BaseEvent,
        { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta } as BaseEvent,
        { type: EventType.TEXT_MESSAGE_END, messageId } as BaseEvent,
    ];
    const custom = (name: string, value: unknown = {}): BaseEvent => ({ type: EventType.CUSTOM, name, value } as BaseEvent);
    const transcript = () => chat.rows().map(row => row.kind === 'user' || row.kind === 'assistant'
        ? `${row.kind}${row.kind === 'user' && row.pending ? '(pending)' : ''}: ${row.text}` : row.kind);

    async function startRun(question = 'First'): Promise<OpenStream> {
        chat.send(question);
        await waitUntil(() => streams.length === runs.length && streams.length > 0 && chat.running());
        const stream = streams.at(-1);
        stream.send(started(runs.at(-1)));
        return stream;
    }

    function queue(content: string): TestRequest {
        chat.send(content);
        const request = http.expectOne(r => r.method === 'POST' && r.url.endsWith(`/api/assistant/threads/${thread()}/messages`));
        expect(request.request.body.content).toBe(content);
        return request;
    }

    // A write that did not run changed nothing: the explorer lists nothing again for it.
    it('tells the explorer about a write that ran, and not one refused or with nothing to do', async () => {
        const wrote = vi.spyOn(TestBed.inject(AssistantChanges), 'wrote').mockImplementation(() => undefined);
        const stream = await startRun('Tidy');
        const write = (id: string, result: string): BaseEvent[] => [
            { type: EventType.TOOL_CALL_START, toolCallId: id, toolCallName: 'delete_prefix' } as BaseEvent,
            { type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: JSON.stringify({ connectionId: 'c-1', bucket: 'photos', keyPrefix: `${id}/` }) } as BaseEvent,
            { type: EventType.TOOL_CALL_END, toolCallId: id } as BaseEvent,
            { type: EventType.TOOL_CALL_RESULT, messageId: `r-${id}`, toolCallId: id, content: result } as BaseEvent,
        ];
        stream.send(...write('a', 'Done.'), ...write('b', 'Refused: Access denied.'), ...write('c', 'Nothing to do: Nothing under c/.'));
        stream.send(finished(runs.at(-1)));
        stream.end();
        await waitUntil(() => !chat.running());
        expect(wrote).toHaveBeenCalledTimes(1);
        expect(wrote.mock.calls[0][0]).toEqual([expect.objectContaining({ key: 'a/', removed: true })]);
    });

    it('puts a message sent while the run goes where the run took it', async () => {
        const stream = await startRun();
        stream.send(...text('a-1', 'Working on it.'));
        const request = queue('Also count the videos');
        const messageId = request.request.body.messageId;
        request.flush({ queued: true });
        await waitUntil(() => transcript().includes('user(pending): Also count the videos'));

        stream.send(custom(QUEUED_MESSAGE_TAKEN, { messageId }), ...text('a-2', 'Videos too.'), finished(runs[0]));
        stream.end();
        await waitUntil(() => !chat.running());

        expect(transcript()).toEqual([
            'user: First', 'assistant: Working on it.', 'user: Also count the videos', 'assistant: Videos too.',
        ]);
        expect(chat.returned()).toBeNull();
    });

    it('gives back a queued message the run ended without', async () => {
        const stream = await startRun();
        queue('Also this').flush({ queued: true });
        stream.send({ type: EventType.RUN_ERROR, message: 'elsewhere', code: 'AssistantSuperseded' } as BaseEvent);
        stream.end();
        await waitUntil(() => !chat.running());

        expect(chat.returned()).toBe('Also this');
        expect(transcript()).not.toContain('user(pending): Also this');
        expect(TestBed.inject(AssistantPanelState).failure().code).toBe('AssistantSuperseded');
    });

    it('starts the next run with a message the finishing run no longer takes', async () => {
        const stream = await startRun();
        queue('Late')
            .flush({ httpStatus: 409, message: 'x', errorCode: 'RunNotActive' }, { status: 409, statusText: 'Conflict' });
        stream.send(...text('a-1', 'Done.'), finished(runs[0]));
        stream.end();

        await waitUntil(() => runs.length === 2);
        expect(runs[1].messages.at(-1)).toEqual(expect.objectContaining({ role: 'user', content: 'Late' }));
        streams[1].send(started(runs[1]), finished(runs[1]));
        streams[1].end();
        await waitUntil(() => !chat.running());
    });

    // The server reads only the last message: questions it refused to queue go together as one.
    it('starts the next run with every message the finishing run no longer takes, as one', async () => {
        const stream = await startRun();
        const notActive = { status: 409, statusText: 'Conflict' };
        queue('Late').flush({ httpStatus: 409, message: 'x', errorCode: 'RunNotActive' }, notActive);
        queue('Later').flush({ httpStatus: 409, message: 'x', errorCode: 'RunNotActive' }, notActive);
        stream.send(...text('a-1', 'Done.'), finished(runs[0]));
        stream.end();

        await waitUntil(() => runs.length === 2);
        expect(runs[1].messages.at(-1)).toEqual(expect.objectContaining({ role: 'user', content: 'Late\n\nLater' }));
        streams[1].send(started(runs[1]), finished(runs[1]));
        streams[1].end();
        await waitUntil(() => !chat.running());
    });

    it('stops after the current step, without a failure', async () => {
        const stream = await startRun();
        chat.stop();
        http.expectOne(r => r.method === 'POST' && r.url.endsWith(`/api/assistant/threads/${thread()}/stop`)).flush(null);
        expect(chat.stopping()).toBe(true);
        stream.send(custom(RUN_STOPPED), finished(runs[0]));
        stream.end();
        await waitUntil(() => !chat.running());

        expect(chat.rows().at(-1).kind).toBe('stopped');
        expect(TestBed.inject(AssistantPanelState).failure()).toBeNull();
        expect(announced).toEqual(['Stopped.']);
    });

    it('drops the stream when the server has not stopped in time', async () => {
        chat.stopGraceMs = 30;
        await startRun();
        chat.stop();
        http.expectOne(r => r.url.endsWith('/stop')).flush(null);
        await waitUntil(() => !chat.running());

        expect(chat.rows().at(-1).kind).toBe('stopped');
        expect(TestBed.inject(AssistantPanelState).failure()).toBeNull();
    });

    it('says when to try again, as the server\'s Retry-After has it', async () => {
        agent.fetch = async (_url, init) => {
            runs.push(runInput(init));
            return new Response(JSON.stringify({ httpStatus: 429, message: 'busy', errorCode: 'AssistantBusy' }),
                { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '10' } });
        };
        chat.send('Hi');
        await waitUntil(() => TestBed.inject(AssistantPanelState).failure());
        expect(TestBed.inject(AssistantPanelState).failure().message).toContain('Try again in 10 seconds');
    });

    it('says once that the answer has ended, never per piece', async () => {
        const stream = await startRun();
        stream.send(...text('a-1', 'One'), ...text('a-2', 'Two'), finished(runs[0]));
        stream.end();
        await waitUntil(() => !chat.running());
        expect(announced).toEqual(['Answer finished.']);
    });

    it('says when the assistant waits for a confirmation', async () => {
        const stream = await startRun();
        stream.send(
            { type: EventType.TOOL_CALL_START, toolCallId: 'call-1', toolCallName: 'confirm_change' } as BaseEvent,
            { type: EventType.TOOL_CALL_ARGS, toolCallId: 'call-1', delta: '{}' } as BaseEvent,
            { type: EventType.TOOL_CALL_END, toolCallId: 'call-1' } as BaseEvent,
            finished(runs[0]),
        );
        stream.end();
        await waitUntil(() => !chat.running());
        expect(announced).toEqual(['The assistant needs your confirmation.']);
    });

    it('sends a card\'s answer again after the AI service changed under it', async () => {
        const stream = await startRun();
        stream.send(
            { type: EventType.TOOL_CALL_START, toolCallId: 'call-1', toolCallName: 'confirm_change' } as BaseEvent,
            { type: EventType.TOOL_CALL_ARGS, toolCallId: 'call-1', delta: '{}' } as BaseEvent,
            { type: EventType.TOOL_CALL_END, toolCallId: 'call-1' } as BaseEvent,
            finished(runs[0]),
        );
        stream.end();
        await waitUntil(() => !chat.running());
        chat.answer('call-1', { confirmationId: 'x', choice: 'ALLOW' });
        await waitUntil(() => streams.length === 2 && chat.running());
        streams[1].send(started(runs[1]), { type: EventType.RUN_ERROR, message: 'other', code: 'AiServiceChanged' } as BaseEvent);
        streams[1].end();
        await waitUntil(() => !chat.running());
        chat.retry();
        await waitUntil(() => streams.length === 3);
        expect(runs[2].messages.at(-1)).toEqual(expect.objectContaining({ role: 'tool', toolCallId: 'call-1' }));
    });
});

describe('AssistantChat after a reload', () => {
    it('takes back the conversation the server kept for the tab, a waiting card still answerable', async () => {
        TestBed.configureTestingModule({ imports: [AssistantPanelModule], providers: assistantHostProviders(fakeExplorer()) });
        sessionStorage.setItem('assistant_thread_id', 'thread-1');
        const chat = TestBed.inject(AssistantChat);
        const http = TestBed.inject(HttpTestingController);
        http.expectOne(r => r.method === 'GET' && r.url.endsWith('/api/assistant/threads/thread-1')).flush({
            threadId: 'thread-1', running: true, interrupted: false, messages: [
                { id: 'm-1', role: 'user', content: 'Delete old/' },
                { id: 'm-2', role: 'assistant', toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'confirm_change', arguments: '{}' } }] },
            ],
        });
        expect(chat.rows().map(row => row.kind)).toEqual(['user', 'tool']);
        expect(chat.rows()[1]).toEqual(expect.objectContaining({ call: expect.objectContaining({ status: 'executing' }) }));
        // Still going at the server: said calmly in the transcript, with Send again, and read again.
        expect(chat.notice()).toBeNull();
        expect(chat.leftRun()).toBe('still-going');
        http.verify();
    });

    it('reads a still-going thread again until the server has finished it', async () => {
        vi.useFakeTimers();
        try {
            TestBed.configureTestingModule({ imports: [AssistantPanelModule], providers: assistantHostProviders(fakeExplorer()) });
            sessionStorage.setItem('assistant_thread_id', 'thread-3');
            const chat = TestBed.inject(AssistantChat);
            const http = TestBed.inject(HttpTestingController);
            const question = { id: 'm-1', role: 'user', content: 'Count the files' };
            const read = () => http.expectOne(r => r.method === 'GET' && r.url.endsWith('/api/assistant/threads/thread-3'));
            read().flush({ threadId: 'thread-3', running: true, interrupted: false, messages: [question] });
            expect(chat.leftRun()).toBe('still-going');

            vi.advanceTimersByTime(RESTORE_REREAD_MS);
            read().flush({ threadId: 'thread-3', running: false, interrupted: false, messages: [
                question, { id: 'm-2', role: 'assistant', content: 'There are 12.' },
            ] });
            expect(chat.rows().map(row => row.kind)).toEqual(['user', 'assistant']);
            expect(chat.leftRun()).toBeNull();
            vi.advanceTimersByTime(RESTORE_REREAD_MS * 2);
            http.verify();
        } finally {
            vi.useRealTimers();
        }
    });

    it('says a question the page left unanswered was interrupted, and asks it again', async () => {
        TestBed.configureTestingModule({ imports: [AssistantPanelModule], providers: assistantHostProviders(fakeExplorer()) });
        sessionStorage.setItem('assistant_thread_id', 'thread-2');
        const chat = TestBed.inject(AssistantChat);
        const agent = TestBed.inject(AssistantAgent);
        const runs: RunAgentInput[] = [];
        agent.fetch = async (_url, init) => { runs.push(runInput(init)); return openStream(init.signal).response; };
        const http = TestBed.inject(HttpTestingController);
        http.expectOne(r => r.url.endsWith('/api/assistant/threads/thread-2')).flush({
            threadId: 'thread-2', running: false, interrupted: true, messages: [{ id: 'm-1', role: 'user', content: 'Please answer slowly' }],
        });
        expect(chat.leftRun()).toBe('interrupted');

        chat.sendAgain();
        await waitUntil(() => runs.length === 1);
        expect(runs[0].threadId).toBe('thread-2');
        expect(runs[0].messages.at(-1)).toEqual(expect.objectContaining({ role: 'user', content: 'Please answer slowly' }));
        expect(chat.leftRun()).toBeNull();
        chat.newConversation();
    });

    // The server reads only the last message, and the page may have left an answer after the question.
    it('asks the question again as the last message when the interrupted run had begun to answer', async () => {
        TestBed.configureTestingModule({ imports: [AssistantPanelModule], providers: assistantHostProviders(fakeExplorer()) });
        sessionStorage.setItem('assistant_thread_id', 'thread-4');
        const chat = TestBed.inject(AssistantChat);
        const agent = TestBed.inject(AssistantAgent);
        const runs: RunAgentInput[] = [];
        agent.fetch = async (_url, init) => { runs.push(runInput(init)); return openStream(init.signal).response; };
        TestBed.inject(HttpTestingController).expectOne(r => r.url.endsWith('/api/assistant/threads/thread-4')).flush({
            threadId: 'thread-4', running: false, interrupted: true, messages: [
                { id: 'm-1', role: 'user', content: 'Count the files' },
                { id: 'm-2', role: 'assistant', content: 'Counting' },
            ],
        });

        chat.sendAgain();
        await waitUntil(() => runs.length === 1);
        const last = runs[0].messages.at(-1);
        expect(last).toEqual(expect.objectContaining({ role: 'user', content: 'Count the files' }));
        expect(last.id).not.toBe('m-1');
        chat.newConversation();
    });

    // A slow read of the kept thread must not replace a question asked and answered meanwhile.
    it('drops a read of the thread that a new question overtook', async () => {
        TestBed.configureTestingModule({ imports: [AssistantPanelModule], providers: assistantHostProviders(fakeExplorer()) });
        sessionStorage.setItem('assistant_thread_id', 'thread-5');
        const chat = TestBed.inject(AssistantChat);
        const agent = TestBed.inject(AssistantAgent);
        const streams: OpenStream[] = [];
        agent.fetch = async (_url, init) => { const stream = openStream(init.signal); streams.push(stream); return stream.response; };
        const read = TestBed.inject(HttpTestingController).expectOne(r => r.url.endsWith('/api/assistant/threads/thread-5'));

        chat.send('New question');
        await waitUntil(() => streams.length === 1 && chat.running());
        streams[0].send(
            { type: EventType.RUN_STARTED, threadId: 'thread-5', runId: 'r-1' } as BaseEvent,
            { type: EventType.TEXT_MESSAGE_START, messageId: 'a-1', role: 'assistant' } as BaseEvent,
            { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'a-1', delta: 'New answer' } as BaseEvent,
            { type: EventType.TEXT_MESSAGE_END, messageId: 'a-1' } as BaseEvent,
            { type: EventType.RUN_FINISHED, threadId: 'thread-5', runId: 'r-1' } as BaseEvent,
        );
        streams[0].end();
        await waitUntil(() => !chat.running());

        read.flush({ threadId: 'thread-5', running: false, interrupted: true, messages: [{ id: 'm-1', role: 'user', content: 'Old question' }] });
        const texts = chat.rows().map(row => row.kind === 'user' || row.kind === 'assistant' ? row.text : row.kind);
        expect(texts).toEqual(['New question', 'New answer']);
        expect(chat.leftRun()).toBeNull();
    });

    it('asks the server for nothing in a tab whose conversation never ran', () => {
        TestBed.configureTestingModule({ imports: [AssistantPanelModule], providers: assistantHostProviders(fakeExplorer()) });
        TestBed.inject(AssistantChat);
        TestBed.inject(HttpTestingController).expectNone(r => r.url.includes('/api/assistant/threads/'));
        expect(sessionStorage.getItem('assistant_thread_id')).toBeNull();
    });
});
