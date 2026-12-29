import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpTestingController } from '@angular/common/http/testing';
import { BaseEvent, EventType, RunAgentInput } from '@ag-ui/core';
import { AssistantAgent } from '../assistant-agent';
import { AssistantPanelModule } from '../assistant-panel.module';
import { answerThread, assistantHostProviders, fakeExplorer, OpenStream, openStream, runInput, waitUntil } from '../assistant-testing';
import { ASSISTANT_INPUT_HEIGHT_KEY, AssistantChatComponent } from './assistant-chat.component';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { AssistantPanelState } from '../assistant-panel-state.service';
import { AssistantChat } from './assistant-chat.service';
import { NARROW_SCREEN_QUERY } from '../../../../layout/service/app.layout.service';

describe('AssistantChatComponent', () => {
    let fixture: ComponentFixture<AssistantChatComponent>;
    let chat: AssistantChat;
    let streams: OpenStream[];
    let runs: RunAgentInput[];

    beforeEach(async () => {
        TestBed.configureTestingModule({ imports: [AssistantPanelModule], providers: assistantHostProviders(fakeExplorer()) });
        const agent = TestBed.inject(AssistantAgent);
        streams = [];
        runs = [];
        agent.fetch = async (_url, init) => {
            runs.push(runInput(init));
            const stream = openStream(init.signal);
            streams.push(stream);
            return stream.response;
        };
        chat = TestBed.inject(AssistantChat);
        answerThread(TestBed.inject(HttpTestingController));
        fixture = TestBed.createComponent(AssistantChatComponent);
        (fixture.nativeElement as HTMLElement).style.cssText = 'display:flex;flex-direction:column;height:300px';
        fixture.autoDetectChanges();
        await fixture.whenStable();
    });

    afterEach(() => TestBed.inject(HttpTestingController).verify());

    const page = () => fixture.nativeElement as HTMLElement;
    const input = () => page().querySelector<HTMLTextAreaElement>('[data-testid="assistant-input"]');
    const transcript = () => page().querySelector<HTMLElement>('[data-testid="assistant-transcript"]');
    async function type(text: string): Promise<void> {
        input().value = text;
        input().dispatchEvent(new Event('input'));
        await fixture.whenStable();
    }
    const key = (init: KeyboardEventInit) => input().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    const run = (): RunAgentInput => runs.at(-1);
    const event = (body: object) => body as BaseEvent;

    it('sends on Enter and keeps a new line on Shift+Enter', async () => {
        await type('Hello');
        key({ key: 'Enter', shiftKey: true });
        expect(runs.length).toBe(0);
        key({ key: 'Enter' });
        await waitUntil(() => runs.length === 1);
        expect(run().messages.at(-1)).toEqual(expect.objectContaining({ role: 'user', content: 'Hello' }));
        expect(input().value).toBe('');
        expect(document.activeElement).toBe(input());
        streams[0].end();
        await waitUntil(() => !chat.running());
    });

    it('puts Stop where Send was while the run goes', async () => {
        expect(page().querySelector('[data-testid="assistant-send"]')).not.toBeNull();
        await type('Hello');
        key({ key: 'Enter' });
        await waitUntil(() => chat.running());
        await fixture.whenStable();
        expect(page().querySelector('[data-testid="assistant-send"]')).toBeNull();
        expect(page().querySelector('[data-testid="assistant-stop"] button').getAttribute('aria-label')).toBe('Stop');
        streams[0].end();
        await waitUntil(() => !chat.running());
        await fixture.whenStable();
        expect(page().querySelector('[data-testid="assistant-stop"]')).toBeNull();
    });

    // Sending while a card waits leaves it unanswered: the input says so before the user types.
    it('says while a card waits that sending skips it', async () => {
        await type('Delete old/');
        key({ key: 'Enter' });
        await waitUntil(() => runs.length === 1);
        expect(input().placeholder).toBe('Add to the answer…');
        streams[0].send(
            event({ type: EventType.RUN_STARTED, threadId: run().threadId, runId: 'r-1' }),
            event({ type: EventType.TOOL_CALL_START, toolCallId: 'call-1', toolCallName: 'confirm_change' }),
            event({ type: EventType.TOOL_CALL_END, toolCallId: 'call-1' }),
            event({ type: EventType.RUN_FINISHED, threadId: run().threadId, runId: 'r-1' }),
        );
        streams[0].end();
        await waitUntil(() => !chat.running());
        await fixture.whenStable();
        // A phone's width has the short form, which fits.
        expect(input().placeholder).toBe(window.matchMedia(NARROW_SCREEN_QUERY).matches
            ? 'Answer above, or type' : 'Choose an answer above, or type to do something else');
    });

    it('says in neutral words that a conversation stays on its AI service, and can stay there', async () => {
        const state = TestBed.inject(AssistantPanelState);
        state.aiServices.set([
            { id: 'ai-1', kind: 'ANTHROPIC', name: 'Work (Claude)', runBy: 'Anthropic', baseUrl: null, model: 'm', isDefault: true, createdAt: '' },
            { id: 'ai-2', kind: 'OPENAI_COMPATIBLE', name: 'Office Llama', runBy: 'llama.office.lan', baseUrl: 'https://llama.office.lan',
                model: 'm', isDefault: false, createdAt: '' },
        ]);
        state.chosenAiServiceId.set('ai-2');
        state.failure.set({ code: 'AiServiceChanged', message: 'x', remedy: 'new-conversation', conversationAiServiceId: 'ai-1', afterStart: true });
        await fixture.whenStable();
        const notice = page().querySelector<HTMLElement>('[data-testid="assistant-service-changed"]');
        expect(notice.querySelector('p').textContent.replace(/\s+/g, ' ').trim()).toBe('This conversation started on Work (Claude). '
            + 'A conversation stays on one AI service, so what it read is not sent to another. To use Office Llama, start a new conversation.');
        expect(Array.from(notice.querySelectorAll('button')).map(button => button.textContent.trim()))
            .toEqual(['Start a new conversation', 'Stay on Work (Claude)']);
        expect(notice.getAttribute('role')).toBe('status');
        expect(page().querySelector('[data-testid="assistant-failure"]')).toBeNull();
        page().querySelector<HTMLButtonElement>('[data-testid="assistant-stay-on"] button').click();
        await fixture.whenStable();
        expect(state.chosenAiServiceId()).toBe('ai-1');
        expect(state.failure()).toBeNull();
    });

    it('lets a run that hit its step limit continue', async () => {
        await type('Tidy everything');
        key({ key: 'Enter' });
        await waitUntil(() => runs.length === 1);
        streams[0].send(
            event({ type: EventType.RUN_STARTED, threadId: run().threadId, runId: 'r-1' }),
            event({ type: EventType.RUN_ERROR, message: 'limit', code: 'RunLimitReached' }),
        );
        streams[0].end();
        await waitUntil(() => !chat.running());
        await fixture.whenStable();
        (page().querySelector('[data-testid="assistant-continue"] button') as HTMLButtonElement).click();
        await waitUntil(() => runs.length === 2);
        expect(run().messages.at(-1)).toEqual(expect.objectContaining({ role: 'user', content: 'Continue.' }));
        streams[1].end();
        await waitUntil(() => !chat.running());
    });

    it('takes back into the input what the run did not take', async () => {
        await type('Draft');
        chat.returned.set('Also this');
        await fixture.whenStable();
        expect(input().value).toBe('Also this\n\nDraft');
    });

    it('follows the answer only while the reader is at its end', async () => {
        await type('Talk');
        key({ key: 'Enter' });
        await waitUntil(() => runs.length === 1);
        const stream = streams[0];
        stream.send(event({ type: EventType.RUN_STARTED, threadId: run().threadId, runId: run().runId }),
            event({ type: EventType.TEXT_MESSAGE_START, messageId: 'a-1', role: 'assistant' }));
        const line = 'A line of the answer that goes on for a while.\n\n';
        stream.send(event({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'a-1', delta: line.repeat(30) }));
        await waitUntil(() => transcript().scrollHeight > transcript().clientHeight * 2);
        await fixture.whenStable();
        const atEnd = () => transcript().scrollHeight - transcript().scrollTop - transcript().clientHeight <= 48;
        await waitUntil(atEnd);
        expect(atEnd()).toBe(true);

        transcript().scrollTop = 0;
        transcript().dispatchEvent(new Event('scroll'));
        stream.send(event({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'a-1', delta: line.repeat(10) }));
        await waitUntil(() => page().querySelector('[data-testid="assistant-jump"]'));
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(transcript().scrollTop).toBe(0);

        (page().querySelector('[data-testid="assistant-jump"] button') as HTMLButtonElement).click();
        await fixture.whenStable();
        expect(atEnd()).toBe(true);
        stream.end();
        await waitUntil(() => !chat.running());
    });

    it('takes the focus when the panel asks for it, as after a saved AI service passed its test', async () => {
        (document.activeElement as HTMLElement)?.blur();
        TestBed.inject(AssistantPanelState).showChatForInput();
        await fixture.whenStable();
        expect(document.activeElement).toBe(input());
    });

    it('is as tall as its text, empty or growing, so no line is cut short', async () => {
        const fits = () => input().scrollHeight <= input().clientHeight;
        await waitUntil(() => input().style.height !== '');
        expect(fits()).toBe(true);
        await type('one\ntwo\nthree');
        await waitUntil(() => input().clientHeight > 40);
        expect(fits()).toBe(true);
    });

    it('keeps the height the message box was dragged to, and grows with the text again on a double-click', async () => {
        const edge = page().querySelector<HTMLElement>('[data-testid="assistant-input-edge"]');
        const before = input().getBoundingClientRect().height;
        edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        const store = (TestBed.inject(KeyValueStorage) as FakeKeyValueStorage).store;
        await waitUntil(() => store.has(ASSISTANT_INPUT_HEIGHT_KEY));

        expect(store.get(ASSISTANT_INPUT_HEIGHT_KEY)).toBe(Math.round(before + 16));
        expect(input().style.height).toBe(`${Math.round(before + 16)}px`);
        // A set height no longer follows the text.
        await type('one\ntwo\nthree\nfour\nfive\nsix');
        expect(input().style.height).toBe(`${Math.round(before + 16)}px`);

        edge.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await waitUntil(() => !store.has(ASSISTANT_INPUT_HEIGHT_KEY));
        await type('one');
        expect(input().getBoundingClientRect().height).toBeLessThan(before + 16);
    });

    it('holds a set height within the chat as it gets shorter, and gives it back when it grows', async () => {
        const edge = page().querySelector<HTMLElement>('[data-testid="assistant-input-edge"]');
        for (let i = 0; i < 5; i++) edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        const set = parseFloat(input().style.height);
        expect(set).toBeGreaterThan(80);

        // 60% of a 100px chat.
        page().style.height = '100px';
        await waitUntil(() => parseFloat(input().style.height) === 60);

        page().style.height = '300px';
        await waitUntil(() => parseFloat(input().style.height) === set);
    });
});
