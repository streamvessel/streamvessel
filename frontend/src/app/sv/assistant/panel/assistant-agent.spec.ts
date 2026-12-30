import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EventType } from '@ag-ui/core';
import { AssistantAgent, AssistantSession, mergeDeltas, NoBucketOnScreen } from './assistant-agent';
import { AssistantForwardedProps } from './api/assistant-api.types';
import { runInput, sseResponse, textRun } from './assistant-testing';

describe('AssistantAgent', () => {
    let zone: NgZone;
    let session: AssistantSession & { signedIn: number };
    let requests: RequestInit[];
    let answer: (init: RequestInit) => Response;
    let props: AssistantForwardedProps | null;

    beforeEach(() => {
        zone = TestBed.inject(NgZone);
        session = { signedIn: 0, headers: () => ({ 'X-XSRF-TOKEN': 'token-1' }), signIn() { this.signedIn++; } };
        requests = [];
        props = { aiServiceId: null, explorer: { connectionId: 'c-1', bucket: 'photos', prefix: '2024/', selectedKeys: ['2024/a.jpg'] } };
        answer = init => sseResponse(textRun(runInput(init), ['Hello', ', ', 'world']));
    });

    function agent(): AssistantAgent {
        const made = new AssistantAgent(zone, session, { url: '/be/api/assistant/agent' }, () => props);
        made.fetch = async (_url, init) => { requests.push(init); return answer(init); };
        return made;
    }

    async function ask(made: AssistantAgent, text = 'Hi'): Promise<void> {
        made.addMessage({ id: crypto.randomUUID(), role: 'user', content: text });
        await zone.run(() => made.runAgent());
    }

    it('streams the answer into its messages', async () => {
        const made = agent();
        await ask(made);
        const last = made.messages[made.messages.length - 1];
        expect(last.role).toBe('assistant');
        expect(last.content).toBe('Hello, world');
    });

    // HttpAgent calls fetch, so CsrfInterceptor never sees a run.
    it('sends the session\'s headers, read again for every run, and the session cookie', async () => {
        const made = agent();
        await ask(made);
        session.headers = () => ({ 'X-XSRF-TOKEN': 'token-2' });
        await ask(made, 'Again');
        const headers = requests.map(init => (init.headers as Record<string, string>)['X-XSRF-TOKEN']);
        expect(headers).toEqual(['token-1', 'token-2']);
        expect(requests[0].credentials).toBe('same-origin');
        expect(requests[0].method).toBe('POST');
    });

    it('sends what the explorer shows with every run', async () => {
        const made = agent();
        await ask(made);
        props = { aiServiceId: 'ai-2', explorer: { connectionId: 'c-1', bucket: 'photos', prefix: '', selectedKeys: [] } };
        await ask(made, 'Again');
        expect(requests.map(init => JSON.parse(init.body as string).forwardedProps)).toEqual([
            { aiServiceId: null, explorer: { connectionId: 'c-1', bucket: 'photos', prefix: '2024/', selectedKeys: ['2024/a.jpg'] } },
            { aiServiceId: 'ai-2', explorer: { connectionId: 'c-1', bucket: 'photos', prefix: '', selectedKeys: [] } },
        ]);
    });

    it('sends nothing with no bucket on screen', async () => {
        props = null;
        await expect(ask(agent())).rejects.toBeInstanceOf(NoBucketOnScreen);
        expect(requests).toEqual([]);
    });

    it('answers a confirmation with what the run that asked sent, wherever the explorer is now', async () => {
        const made = agent();
        await ask(made);
        const asked = props;
        props = null;
        made.addMessage({ id: 'tool-1', role: 'tool', toolCallId: 'call-1', content: '{"decision":"ALLOW"}' });
        await zone.run(() => made.runAgent());
        expect(runInput(requests[1]).forwardedProps).toEqual(asked);
        await expect(ask(made)).rejects.toBeInstanceOf(NoBucketOnScreen);
    });

    it('sends no header of a session that has none', async () => {
        session.headers = () => ({});
        await ask(agent());
        expect((requests[0].headers as Record<string, string>)['X-XSRF-TOKEN']).toBeUndefined();
    });

    // NotAuthorizedInterceptor never sees a run either.
    it('sends the user to sign in, inside the zone, when the backend refuses the session', async () => {
        let inZone: boolean | null = null;
        session.signIn = () => { inZone = NgZone.isInAngularZone(); session.signedIn++; };
        answer = () => new Response('{"error":"Unauthorized"}', { status: 401, headers: { 'Content-Type': 'application/json' } });
        await expect(ask(agent())).rejects.toBeTruthy();
        expect(session.signedIn).toBe(1);
        expect(inZone).toBe(true);
    });

    it('leaves any other refusal to the chat', async () => {
        answer = () => new Response('busy', { status: 429 });
        await expect(ask(agent())).rejects.toBeTruthy();
        expect(session.signedIn).toBe(0);
    });

    it('reads the stream outside the zone', async () => {
        let fetchedInZone: boolean | null = null;
        const made = agent();
        made.fetch = async (_url, init) => { fetchedInZone = NgZone.isInAngularZone(); return answer(init); };
        await ask(made);
        expect(fetchedInZone).toBe(false);
    });

    it('keeps itself in a copy', async () => {
        const made = agent();
        await ask(made);
        const copy = made.clone();
        expect(copy).toBeInstanceOf(AssistantAgent);
        expect(copy.threadId).toBe(made.threadId);
        expect(copy.messages).toEqual(made.messages);
        expect(copy.messages).not.toBe(made.messages);
    });
});

describe('mergeDeltas', () => {
    it('folds consecutive deltas of one message or call, and nothing else', () => {
        const text = (messageId: string, delta: string) => ({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta });
        const args = (toolCallId: string, delta: string) => ({ type: EventType.TOOL_CALL_ARGS, toolCallId, delta });
        const end = { type: EventType.TEXT_MESSAGE_END, messageId: 'a' };
        expect(mergeDeltas([text('a', 'He'), text('a', 'llo'), end, text('b', 'x'), text('c', 'y'), args('t', '{"a"'), args('t', ':1}')]))
            .toEqual([text('a', 'Hello'), end, text('b', 'x'), text('c', 'y'), args('t', '{"a":1}')]);
    });
});
