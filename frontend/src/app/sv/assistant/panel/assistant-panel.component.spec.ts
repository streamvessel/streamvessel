import { EnvironmentProviders, Provider } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpTestingController } from '@angular/common/http/testing';
import { BaseEvent, EventType, RunAgentInput } from '@ag-ui/core';
import { MessageService } from 'primeng/api';
import { providePrimeNG } from 'primeng/config';
import { primeNgConfig } from '../../../service/primeng-theme';
import { AssistantAgent } from './assistant-agent';
import {
    AI_SERVICE, answerPanelReads, assistantHostProviders, FakeExplorer, fakeExplorer, runInput, sseResponse, textRun, waitUntil,
} from './assistant-testing';
import { AssistantPanelComponent, blockedReason, placeLine } from './assistant-panel.component';
import { AssistantPanelModule } from './assistant-panel.module';
import { AssistantReasoningComponent } from './assistant-reasoning.component';
import { ASSISTANT_PACE_MS } from './paced-into-zone';
import { AssistantChat } from './chat/assistant-chat.service';
import { Consent } from './api/assistant-api.types';

describe('AssistantPanelComponent', () => {
    let fixture: ComponentFixture<AssistantPanelComponent>;
    let agent: AssistantAgent;
    let http: HttpTestingController;
    let explorer: FakeExplorer;
    let runs: RunAgentInput[];
    let answer: (input: RunAgentInput) => Response;

    async function open(aiServices = [AI_SERVICE], consents: Consent[] = [], providers: (Provider | EnvironmentProviders)[] = []): Promise<void> {
        TestBed.configureTestingModule({
            imports: [AssistantPanelModule],
            providers: [...assistantHostProviders(explorer), ...providers],
        });
        http = TestBed.inject(HttpTestingController);
        fixture = TestBed.createComponent(AssistantPanelComponent);
        fixture.autoDetectChanges();
        answerPanelReads(http, aiServices, consents);
        await fixture.whenStable();
        agent = TestBed.inject(AssistantAgent);
        runs = [];
        agent.fetch = async (_url, init) => {
            const input = runInput(init);
            runs.push(input);
            return answer(input);
        };
    }

    beforeEach(() => {
        explorer = fakeExplorer();
        answer = input => sseResponse(textRun(input, ['Done.']));
    });

    const page = () => fixture.nativeElement as HTMLElement;
    const text = (testId: string) => page().querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? null;

    /** Settles when the agent's next run has ended, however it ended. */
    function runEnded(): Promise<void> {
        return new Promise(resolve => {
            const subscription = agent.subscribe({ onRunFinalized: () => { subscription.unsubscribe(); resolve(); } });
        });
    }

    async function ask(question: string): Promise<void> {
        const ended = runEnded();
        fixture.ngZone.run(() => TestBed.inject(AssistantChat).send(question));
        await ended;
        await fixture.whenStable();
    }

    // The server declares confirm_change itself and ignores what a run declares.
    it('declares no tools of its own', async () => {
        await open();
        await ask('Hi');
        expect(runs[0].tools).toEqual([]);
    });

    it('shows what it works on: connection, bucket, folder and selection', async () => {
        explorer = fakeExplorer({ selected: ['2024/a.jpg', '2024/b.jpg'] });
        await open();
        await fixture.whenStable();
        expect(text('assistant-context')).toContain('Main › photos › 2024');
        expect(text('assistant-context-selection')).toContain('2 selected');
    });

    it('keeps part of the place in view beside the AI service picker in the narrowest dock', async () => {
        // The real theme, which gives the picker its width.
        await open([AI_SERVICE, { ...AI_SERVICE, id: 'ai-2', name: 'Second service', isDefault: false }], [],
            [providePrimeNG(primeNgConfig)]);
        page().style.cssText = 'display:block;width:288px';
        await fixture.whenStable();
        const head = page().querySelector<HTMLElement>('.assistant-head');
        const box = (selector: string) => page().querySelector(selector).getBoundingClientRect();
        expect(page().querySelector('[data-testid="assistant-ai-service"]')).not.toBeNull();
        expect(head.scrollWidth).toBeLessThanOrEqual(head.clientWidth);
        // 5.5rem for the icon and the place; the picker gives up the rest.
        expect(box('.assistant-context').width).toBeGreaterThanOrEqual(5.5 * 14 - 1);
        expect(box('.assistant-head-actions').right).toBeLessThanOrEqual(box('.assistant-head').right + 0.5);
    });

    it('sends what the explorer shows, and the AI service chosen, with each run', async () => {
        explorer = fakeExplorer({ selected: ['2024/a.jpg'] });
        await open();
        await ask('What is this?');
        expect(runs[0].forwardedProps).toEqual(expect.objectContaining({
            aiServiceId: null,
            explorer: { connectionId: 'c-1', bucket: 'photos', prefix: '2024/', selectedKeys: ['2024/a.jpg'] },
        }));
    });

    it('draws a streamed answer through the safe renderer, with no image', async () => {
        await open();
        answer = input => sseResponse(textRun(input, ['Here is **the chart**: ', '![chart](https://example.com/c.png)', ' and ![half](https://exa']));
        await ask('Show me');
        expect(page().textContent).toContain('the chart');
        expect(page().querySelectorAll('img').length).toBe(0);
        const markdown = page().querySelector('[data-testid="assistant-markdown"]');
        expect(markdown.querySelector('strong').textContent).toBe('the chart');
        expect(markdown.querySelector('a').getAttribute('href')).toBe('https://example.com/c.png');
    });

    // Passes less than 50 ms apart count as one: an entry may set off a few of its own.
    it('enters the zone at most every 250 ms while an answer streams', async () => {
        await open();
        const deltas = Array.from({ length: 150 }, (_, i) => `word${i} `);
        answer = input => sseResponse(textRun(input, deltas), 10);
        const passes: number[] = [];
        const counting = fixture.ngZone.onMicrotaskEmpty.subscribe(() => passes.push(performance.now()));

        const started = performance.now();
        await ask('Talk');
        const streamedMs = performance.now() - started;
        counting.unsubscribe();

        const bursts = passes.filter((at, i) => i === 0 || at - passes[i - 1] > 50).length;
        expect(bursts).toBeLessThanOrEqual(Math.ceil(streamedMs / ASSISTANT_PACE_MS) + 2);
        expect(passes.length).toBeLessThan(deltas.length);
        expect(page().textContent).toContain('word149');
    });

    it('says where changes do not ask, how to recover, and undoes it from the chip', async () => {
        await open([AI_SERVICE], [{ id: 'k-1', connectionId: 'c-1', bucket: 'photos', createdAt: '' }]);
        http.expectOne(r => r.url.endsWith('/api/s3/connections/c-1/versioning')).flush({ status: 'ON' });
        await fixture.whenStable();
        expect(text('assistant-consent-chip')).toContain('restore them from your storage provider\'s console');
        (page().querySelector('[data-testid="assistant-chip-ask-first"] button') as HTMLButtonElement).click();
        http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/api/assistant/consents/k-1')).flush(null);
        await fixture.whenStable();
        expect(page().querySelector('[data-testid="assistant-consent-chip"]')).toBeNull();
    });

    it('opens a place an answer links to in the explorer, and never follows the link', async () => {
        await open();
        answer = input => sseResponse(textRun(input, [
            'In [reports/2025/](sv:place?c=c-1&b=photos&p=reports%2F2025%2F), see [a.txt](sv:place?c=c-1&b=photos&p=old%2Fa.txt) ',
            'and [gone](sv:place?c=gone&b=x).',
        ]));
        await ask('Where?');
        const links = Array.from(page().querySelectorAll<HTMLAnchorElement>('[data-testid="assistant-answer"] a[data-place]'));
        expect(links.map(a => a.textContent)).toEqual(['reports/2025/', 'a.txt', 'gone']);

        const clicked = new MouseEvent('click', { bubbles: true, cancelable: true });
        links[0].dispatchEvent(clicked);
        expect(clicked.defaultPrevented).toBe(true);
        links[1].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
        expect(explorer.opened).toEqual([
            { connectionId: 'c-1', bucket: 'photos', folder: 'reports/2025/', pane: 'focused' },
            // A file opens its folder, where the pane selects it; Shift opens a pane of its own.
            { connectionId: 'c-1', bucket: 'photos', folder: 'old/', pane: 'new', reveal: 'old/a.txt' },
        ]);

        const toasts = vi.spyOn(TestBed.inject(MessageService), 'add');
        links[2].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn', summary: 'That place isn\'t in your connections.' }));
        expect(explorer.opened.length).toBe(2);
    });

    // The eye is ours, drawn from the parsed place: a file gets one, a folder none.
    it('opens a file an answer links to through the eye after it, named by its key', async () => {
        await open();
        answer = input => sseResponse(textRun(input, [
            'See [the report](sv:place?c=c-1&b=photos&p=old%2Fa.txt) in [old/](sv:place?c=c-1&b=photos&p=old%2F).',
        ]));
        await ask('Where?');
        const eyes = Array.from(page().querySelectorAll<HTMLButtonElement>('[data-testid="assistant-answer"] [data-testid="assistant-place-view"]'));
        expect(eyes.length).toBe(1);
        expect(eyes[0].getAttribute('aria-label')).toBe('Open a.txt');
        expect(eyes[0].previousElementSibling.textContent).toBe('the report');

        const clicked = new MouseEvent('click', { bubbles: true, cancelable: true });
        eyes[0].querySelector('i').dispatchEvent(clicked);
        expect(clicked.defaultPrevented).toBe(true);
        expect(explorer.opened).toEqual([
            { connectionId: 'c-1', bucket: 'photos', folder: 'old/', pane: 'focused', reveal: 'old/a.txt', view: true },
        ]);
    });

    it('opens a place asked for in a new pane here when no pane fits beside it, and says so', async () => {
        explorer = fakeExplorer({ canAddPane: false });
        await open();
        answer = input => sseResponse(textRun(input, ['See [old/](sv:place?c=c-1&b=photos&p=old%2F).']));
        await ask('Where?');
        const toasts = vi.spyOn(TestBed.inject(MessageService), 'add');
        page().querySelector('[data-testid="assistant-answer"] a[data-place]')
            .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
        expect(explorer.opened).toEqual([{ connectionId: 'c-1', bucket: 'photos', folder: 'old/', pane: 'new' }]);
        expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ summary: 'No room for another pane: opened it in this one.' }));
    });

    it('links the places a tool row names, both ends of a copy', async () => {
        await open();
        answer = input => sseResponse([
            { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId },
            { type: EventType.TOOL_CALL_START, toolCallId: 't-1', toolCallName: 'copy_prefix' },
            { type: EventType.TOOL_CALL_ARGS, toolCallId: 't-1', delta: JSON.stringify({
                connectionId: 'c-1', sourceBucket: 'photos', sourcePrefix: 'reports/', destinationBucket: 'backup', destinationPrefix: 'notes/',
            }) },
            { type: EventType.TOOL_CALL_END, toolCallId: 't-1' },
            { type: EventType.TOOL_CALL_RESULT, messageId: 'r-1', toolCallId: 't-1', content: '{}' },
            { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId },
        ] as BaseEvent[]);
        await ask('Copy reports');
        const row = page().querySelector('[data-testid="assistant-tool-row"]');
        expect(row.querySelector('.assistant-tool-doing').textContent).toBe('Copied the folder');
        expect(row.querySelector('.assistant-tool-subject').textContent.replace(/\s+/g, ' ').trim()).toBe('reports/ in photos to notes/ in backup');
        const places = row.querySelectorAll<HTMLButtonElement>('[data-testid="assistant-place"]');
        expect(places.length).toBe(4);
        expect(places[2].title).toContain('Open backup › notes/ in the explorer');
        places[2].click();
        expect(explorer.opened).toEqual([{ connectionId: 'c-1', bucket: 'backup', folder: 'notes/', pane: 'focused' }]);
        // Folders only: no eye.
        expect(row.querySelectorAll('[data-testid="assistant-place-view"]').length).toBe(0);
    });

    // A prefix may end mid-name: not an item to find, but where to look.
    it('shows a tool\'s name prefix as the folder it is in, with no eye', async () => {
        await open();
        answer = input => sseResponse([
            { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId },
            { type: EventType.TOOL_CALL_START, toolCallId: 't-1', toolCallName: 'find_objects' },
            { type: EventType.TOOL_CALL_ARGS, toolCallId: 't-1', delta: JSON.stringify({ connectionId: 'c-1', bucket: 'photos', prefix: 'reports/q' }) },
            { type: EventType.TOOL_CALL_END, toolCallId: 't-1' },
            { type: EventType.TOOL_CALL_RESULT, messageId: 'r-1', toolCallId: 't-1', content: '{}' },
            { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId },
        ] as BaseEvent[]);
        await ask('Find them');
        const row = page().querySelector('[data-testid="assistant-tool-row"]');
        expect(row.querySelectorAll('[data-testid="assistant-place-view"]').length).toBe(0);
        row.querySelector<HTMLButtonElement>('[data-testid="assistant-place"]').click();
        expect(explorer.opened).toEqual([{ connectionId: 'c-1', bucket: 'photos', folder: 'reports/', pane: 'focused' }]);
    });

    it('gives a file a tool row names an eye that opens it', async () => {
        await open();
        answer = input => sseResponse([
            { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId },
            { type: EventType.TOOL_CALL_START, toolCallId: 't-1', toolCallName: 'read_object' },
            { type: EventType.TOOL_CALL_ARGS, toolCallId: 't-1', delta: JSON.stringify({ connectionId: 'c-1', bucket: 'photos', key: 'old/a.txt' }) },
            { type: EventType.TOOL_CALL_END, toolCallId: 't-1' },
            { type: EventType.TOOL_CALL_RESULT, messageId: 'r-1', toolCallId: 't-1', content: '{}' },
            { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId },
        ] as BaseEvent[]);
        await ask('Read it');
        const eye = page().querySelector<HTMLButtonElement>('[data-testid="assistant-tool-row"] [data-testid="assistant-place-view"]');
        expect(eye.getAttribute('aria-label')).toBe('Open a.txt');
        expect(eye.title).toContain('Open a.txt');
        eye.click();
        expect(explorer.opened).toEqual([{ connectionId: 'c-1', bucket: 'photos', folder: 'old/', pane: 'focused', reveal: 'old/a.txt', view: true }]);
    });

    it('takes no question with no bucket open, or off S3', async () => {
        explorer = fakeExplorer({ bucket: null });
        await open();
        expect(text('assistant-blocked')).toContain('Open a bucket');
        expect(page().querySelector('app-assistant-chat').classList).toContain('is-hidden');
    });

    it('asks for an AI service before the first question', async () => {
        await open([]);
        expect(text('assistant-blocked')).toContain('Connect an AI account you pay for');
        (page().querySelector('[data-testid="assistant-add-ai-service"] button') as HTMLButtonElement).click();
        await fixture.whenStable();
        expect(page().querySelector('[data-testid="ai-service-form"]')).not.toBeNull();
    });

    it('shows a failure the stream carried, with its remedy and the AI service\'s words', async () => {
        await open();
        answer = input => sseResponse([
            { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId },
            { type: EventType.RUN_ERROR, message: 'refused', code: 'AiServiceRejectedKey', metadata: { aiService: { status: 401, message: 'invalid x-api-key' } } },
        ] as BaseEvent[]);
        await ask('Hi');
        const failure = page().querySelector('[data-testid="assistant-failure"]');
        expect(failure.getAttribute('data-code')).toBe('AiServiceRejectedKey');
        expect(failure.textContent).toContain('refused the key');
        expect(text('assistant-failure-said')).toContain('invalid x-api-key');
        expect(page().querySelector('[data-testid="assistant-open-settings"]')).not.toBeNull();
    });

    it('shows a failure before the stream, from the HTTP answer', async () => {
        await open();
        answer = () => new Response(JSON.stringify({ httpStatus: 429, message: 'busy', errorCode: 'AssistantBusy' }),
            { status: 429, headers: { 'Content-Type': 'application/json' } });
        await ask('Hi');
        expect(page().querySelector('[data-testid="assistant-failure"]').getAttribute('data-code')).toBe('AssistantBusy');
        expect(page().querySelector('[data-testid="assistant-retry"]')).not.toBeNull();
    });

    it('shows no failure for a run the user stopped', async () => {
        await open();
        answer = input => sseResponse([
            { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId },
            { type: EventType.RUN_ERROR, message: 'Run aborted', code: 'abort' },
        ] as BaseEvent[]);
        await ask('Hi');
        expect(page().querySelector('[data-testid="assistant-failure"]')).toBeNull();
        answer = () => { throw new DOMException('signal is aborted without reason', 'AbortError'); };
        await ask('Again');
        expect(page().querySelector('[data-testid="assistant-failure"]')).toBeNull();
    });

    // The server reads only the last message, which after a failure mid-answer is no longer the question.
    it('asks the question again after a failure mid-answer', async () => {
        await open();
        answer = input => sseResponse([
            { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId },
            { type: EventType.TEXT_MESSAGE_START, messageId: 'm-1', role: 'assistant' },
            { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm-1', delta: 'Half an' },
            { type: EventType.TEXT_MESSAGE_END, messageId: 'm-1' },
            { type: EventType.RUN_ERROR, message: 'down', code: 'AiServiceUnavailable' },
        ] as BaseEvent[]);
        await ask('How big is photos?');
        answer = input => sseResponse(textRun(input, ['Whole.']));
        (page().querySelector('[data-testid="assistant-retry"] button') as HTMLButtonElement).click();
        await waitUntil(() => runs.length >= 2);
        const last = runs.at(-1).messages.at(-1);
        expect(last.role).toBe('user');
        expect(last.content).toBe('How big is photos?');
    });

    it('starts a new conversation on an expired thread', async () => {
        await open();
        const before = runs.length;
        answer = input => sseResponse([
            { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId },
            { type: EventType.RUN_ERROR, message: 'gone', code: 'ThreadExpired' },
        ] as BaseEvent[]);
        await ask('Hi');
        const firstThread = runs[before].threadId;
        (page().querySelector('[data-testid="assistant-restart"] button') as HTMLButtonElement).click();
        await fixture.whenStable();
        expect(page().querySelector('[data-testid="assistant-failure"]')).toBeNull();
        answer = input => sseResponse(textRun(input, ['Fresh.']));
        await ask('Again');
        expect(runs.at(-1).threadId).not.toBe(firstThread);
        expect(runs.at(-1).messages.filter(m => m.role === 'user').length).toBe(1);
    });

    it('asks before a change, and answers with the decision alone', async () => {
        await open();
        const args = {
            confirmationId: 'c-1', action: 'DELETE', connection: { connectionId: 'c-1', connectionName: 'Main', bucket: 'photos' },
            keys: ['a.jpg'], objects: 1, bytes: 10, versioning: 'NEVER_ON', overwrites: false, canStoreConsent: true, canTurnOnVersioning: true, canAskOwner: false,
        };
        answer = input => {
            if (runs.length > 1) return sseResponse(textRun(input, ['Deleted.'], 'answer-2'));
            return sseResponse([
                { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId },
                { type: EventType.TOOL_CALL_START, toolCallId: 'call-1', toolCallName: 'confirm_change' },
                { type: EventType.TOOL_CALL_ARGS, toolCallId: 'call-1', delta: JSON.stringify(args) },
                { type: EventType.TOOL_CALL_END, toolCallId: 'call-1' },
                { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId },
            ] as BaseEvent[]);
        };
        const asked = runEnded();
        fixture.ngZone.run(() => TestBed.inject(AssistantChat).send('Delete a.jpg'));
        await waitUntil(() => page().querySelector('[data-testid="confirm-change-allow"] button'));
        expect(text('confirm-change-where')).toBe('In Main › photos');

        (page().querySelector('[data-testid="confirm-change-allow"] button') as HTMLButtonElement).click();
        await asked;
        await waitUntil(() => runs.length >= 2);
        await fixture.whenStable();

        expect(runs.length).toBe(2);
        const result = runs[1].messages.find(m => m.role === 'tool');
        expect(JSON.parse(result.content as string)).toEqual({ confirmationId: 'c-1', decision: 'ALLOW' });
        expect(page().querySelector('[data-testid="confirm-change-allow"]')).toBeNull();
    });
});

describe('the panel\'s words', () => {
    it('names the place as connection › bucket › folder', () => {
        expect(placeLine({ state: 'ready', connectionName: 'Main', owned: true, selectionCount: 0,
            view: { connectionId: 'c', bucket: 'photos', prefix: 'a/b/' } })).toBe('Main › photos › a/b');
        expect(placeLine({ state: 'no-bucket' })).toBe('No bucket open');
    });

    it('says why it takes no question', () => {
        expect(blockedReason({ state: 'unsupported', connectionName: 'Zoom' }, false)).toContain('Zoom is not one');
        expect(blockedReason({ state: 'no-bucket' }, true)).toContain('Connect an AI account you pay for');
    });
});

describe('AssistantReasoningComponent', () => {
    it('draws reasoning through the safe renderer, with no image', async () => {
        TestBed.configureTestingModule({ imports: [AssistantPanelModule] });
        const fixture = TestBed.createComponent(AssistantReasoningComponent);
        fixture.componentRef.setInput('text', 'Looking ![x](https://evil.example/t.png) <img src="https://evil.example/u.png">');
        fixture.detectChanges();
        await fixture.whenStable();
        const element = fixture.nativeElement as HTMLElement;
        expect(element.textContent).toContain('Looking');
        expect(element.querySelector('img')).toBeNull();
    });
});
