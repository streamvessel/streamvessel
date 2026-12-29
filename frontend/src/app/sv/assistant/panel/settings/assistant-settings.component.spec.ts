import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpTestingController } from '@angular/common/http/testing';
import { BucketPermission } from '../api/assistant-api.types';
import { AssistantContextService } from '../assistant-context.service';
import { AssistantPanelModule } from '../assistant-panel.module';
import { AssistantPanelState } from '../assistant-panel-state.service';
import { AI_SERVICE, answerBucketPermissions, assistantHostProviders, fakeExplorer } from '../assistant-testing';
import {
    AssistantSettingsComponent, bucketPermissionGroups, ENTER_NEW_KEY, IN_ACCOUNT_LIST, LIST_NOT_OFFERED, listPixels, NEW_KEY_HINT, SAVED_KEY_STAYS,
    savedKeyView, SETTINGS_INTRO, TYPE_MODEL, TYPE_OR_ENTER_KEY, UNLISTED_MODEL,
} from './assistant-settings.component';

describe('AssistantSettingsComponent', () => {
    let fixture: ComponentFixture<AssistantSettingsComponent>;
    let http: HttpTestingController;

    async function open(services = [AI_SERVICE], permissions: BucketPermission[] = []): Promise<void> {
        TestBed.configureTestingModule({ imports: [AssistantPanelModule], providers: assistantHostProviders(fakeExplorer()) });
        http = TestBed.inject(HttpTestingController);
        const state = TestBed.inject(AssistantPanelState);
        state.aiServices.set(services);
        // The panel reads the user's connections as it samples the explorer; settings names them from there.
        TestBed.inject(AssistantContextService).refresh();
        fixture = TestBed.createComponent(AssistantSettingsComponent);
        fixture.autoDetectChanges();
        answerBucketPermissions(http, permissions);
        await fixture.whenStable();
    }

    const page = () => fixture.nativeElement as HTMLElement;
    const el = <T extends Element>(selector: string) => page().querySelector(selector) as T;
    async function type(selector: string, value: string): Promise<void> {
        const input = el<HTMLInputElement>(selector);
        input.value = value;
        input.dispatchEvent(new Event('input'));
        await fixture.whenStable();
    }
    async function click(testId: string): Promise<void> {
        el<HTMLButtonElement>(`[data-testid="${testId}"] button`).click();
        await fixture.whenStable();
    }

    it('lists the AI services, never their keys', async () => {
        await open();
        const row = el('[data-testid="ai-service-row"]');
        expect(row.textContent).toContain('Work');
        expect(row.textContent).toContain('Anthropic · a-model');
        expect(row.textContent).toContain('Default');
    });

    it('opens the form at once when there is none', async () => {
        await open([]);
        expect(el('[data-testid="ai-service-form"]')).not.toBeNull();
    });

    it('adds one with its key, then tests it', async () => {
        await open([]);
        await type('#ai-service-name', 'Mine');
        await type('#ai-service-model', 'm-1');
        await type('#ai-service-key', 'sk-secret');
        await click('ai-service-save');
        const create = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/assistant/ai-services'));
        expect(create.request.body).toEqual({ kind: 'ANTHROPIC', name: 'Mine', model: 'm-1', baseUrl: null, isDefault: true, apiKey: 'sk-secret' });
        create.flush({ ...AI_SERVICE, id: 'ai-9', name: 'Mine' });
        http.expectOne(r => r.method === 'GET' && r.url.endsWith('/api/assistant/ai-services')).flush([]);
        http.expectOne(r => r.url.endsWith('/ai-services/ai-9/test')).flush({ toolsSupported: true, model: 'm-1-2026' });
        expect(TestBed.inject(AssistantPanelState).view()).toBe('chat');
        // The Save that had the focus is gone with its form: the message box takes it.
        expect(TestBed.inject(AssistantPanelState).inputFocusRequests()).toBe(1);
    });

    it('stays on settings when the user has started another service while the test ran', async () => {
        await open([]);
        const state = TestBed.inject(AssistantPanelState);
        state.view.set('settings');
        await type('#ai-service-name', 'Mine');
        await type('#ai-service-model', 'm-1');
        await type('#ai-service-key', 'sk-secret');
        await click('ai-service-save');
        http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/assistant/ai-services')).flush({ ...AI_SERVICE, id: 'ai-9' });
        http.expectOne(r => r.method === 'GET' && r.url.endsWith('/api/assistant/ai-services')).flush([{ ...AI_SERVICE, id: 'ai-9' }]);
        await fixture.whenStable();
        await click('ai-service-add');
        await type('#ai-service-name', 'Second');
        http.expectOne(r => r.url.endsWith('/ai-services/ai-9/test')).flush({ toolsSupported: true, model: 'm-1' });
        await fixture.whenStable();

        expect(state.view()).toBe('settings');
        expect(state.inputFocusRequests()).toBe(0);
        expect(el<HTMLInputElement>('#ai-service-name').value).toBe('Second');
    });

    it('stays on settings when the test after a save fails, and a row\'s Test never leaves', async () => {
        await open([]);
        const state = TestBed.inject(AssistantPanelState);
        state.view.set('settings');
        await type('#ai-service-name', 'Mine');
        await type('#ai-service-model', 'm-1');
        await type('#ai-service-key', 'sk-secret');
        await click('ai-service-save');
        http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/assistant/ai-services')).flush({ ...AI_SERVICE, id: 'ai-9' });
        http.expectOne(r => r.method === 'GET' && r.url.endsWith('/api/assistant/ai-services')).flush([]);
        http.expectOne(r => r.url.endsWith('/ai-services/ai-9/test'))
            .flush({ httpStatus: 422, errorCode: 'ToolsUnsupported', message: 'no tools' }, { status: 422, statusText: 'Unprocessable' });
        expect(state.view()).toBe('settings');

        fixture.componentInstance.test(AI_SERVICE);
        http.expectOne(r => r.url.endsWith('/ai-services/ai-1/test')).flush({ toolsSupported: true, model: 'm' });
        expect(state.view()).toBe('settings');
    });

    it('starts from a suggested model, says where to get a key, and follows a change of kind', async () => {
        await open([]);
        expect(el('[data-testid="ai-service-intro"]').textContent.trim()).toBe(SETTINGS_INTRO);
        expect(el<HTMLInputElement>('#ai-service-model').value).toBe('claude-sonnet-5-5');
        expect(el<HTMLAnchorElement>('[data-testid="ai-service-get-key"]').href).toContain('console.anthropic.com');
        fixture.componentInstance.update('choice', 'OPENAI');
        await fixture.whenStable();
        expect(el<HTMLInputElement>('#ai-service-model').value).toBe('gpt-6.2-sol');
        expect(el<HTMLAnchorElement>('[data-testid="ai-service-get-key"]').href).toContain('platform.openai.com');
        // A model the user named stays; an address of their own has no key page.
        await type('#ai-service-model', 'my-model');
        fixture.componentInstance.update('choice', 'OPENAI_COMPATIBLE');
        await fixture.whenStable();
        expect(el<HTMLInputElement>('#ai-service-model').value).toBe('my-model');
        expect(el('[data-testid="ai-service-get-key"]')).toBeNull();
    });

    describe('the model', () => {
        const options = () => Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid="ai-service-model-option"]'));
        const hint = () => el('[data-testid="ai-service-model-hint"]')?.textContent?.trim();

        async function showModels(): Promise<void> {
            el<HTMLButtonElement>('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown').click();
            await fixture.whenStable();
        }

        it('is picked from the provider\'s models, each with a word on what it is good for, and saved by its id', async () => {
            await open([]);
            expect(hint()).toBe('Claude Sonnet 5.5 · Recommended · Fast and capable, moderate cost');
            await showModels();
            // The button lists them all, whatever the field holds, with earlier versions folded away.
            expect(options().map(option => option.dataset['model'])).toEqual([
                'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-haiku-5-5',
            ]);
            const groups = Array.from(document.body.querySelectorAll('.assistant-model-group')).map(group => group.textContent.trim());
            expect(groups).toEqual(['Recommended', 'Other models']);
            expect(document.body.querySelector('[data-testid="ai-service-earlier-hidden"]').textContent.trim())
                .toBe('3 earlier versions not shown. Type a name to find them.');
            const opus = options()[1];
            expect(opus.textContent).toContain('Most capable, slower, higher cost');
            // A screen reader hears the row whole, not only its id.
            expect(opus.closest('[role="option"]').getAttribute('aria-label'))
                .toBe('Claude Opus 5.5, Most capable, slower, higher cost, claude-opus-5-5');
            (opus.closest('[role="option"]') as HTMLElement).click();
            await fixture.whenStable();
            expect(el<HTMLInputElement>('#ai-service-model').value).toBe('claude-opus-5-5');
            expect(hint()).toBe('Claude Opus 5.5 · Most capable, slower, higher cost');

            await type('#ai-service-name', 'Mine');
            await type('#ai-service-key', 'sk-secret');
            await click('ai-service-save');
            const create = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/assistant/ai-services'));
            expect(create.request.body.model).toBe('claude-opus-5-5');
        });

        it('opens where the field stands, without scrolling the settings', async () => {
            await open([]);
            const settings = el<HTMLElement>('.assistant-settings');
            settings.style.height = '200px';
            settings.scrollTop = 40;
            const before = settings.scrollTop;
            await showModels();
            expect(options().length).toBeGreaterThan(0);
            expect(settings.scrollTop).toBe(before);
        });

        it('opens below when there is room there, else on the roomier side, within its bounds', () => {
            expect(listPixels(500, 100, 352)).toBe(352);
            expect(listPixels(250, 400, 352)).toBe(250);
            expect(listPixels(180, 400, 352)).toBe(180);
            expect(listPixels(90, 300, 352)).toBe(300);
            expect(listPixels(40, 60, 352)).toBe(128);
        });

        it('shows the id when the model already chosen is picked again', async () => {
            await open([]);
            await showModels();
            (options()[0].closest('[role="option"]') as HTMLElement).click();
            await fixture.whenStable();
            await showModels();
            await fixture.whenStable();
            expect(el<HTMLInputElement>('#ai-service-model').value).toBe('claude-sonnet-5-5');
            expect(fixture.componentInstance['form']().model).toBe('claude-sonnet-5-5');
        });

        it('narrows as it is typed, and takes a model the list does not know', async () => {
            await open([]);
            await type('#ai-service-model', 'haiku');
            await new Promise(resolve => setTimeout(resolve));
            await fixture.whenStable();
            expect(options().map(option => option.dataset['model'])).toEqual(['claude-haiku-5-5', 'claude-haiku-4-5']);
            expect(fixture.componentInstance['form']().model).toBe('haiku');
            expect(hint()).toBe(UNLISTED_MODEL);
        });

        it('is an id the phone keyboard leaves alone, tied to the line under it', async () => {
            await open([]);
            const input = el<HTMLInputElement>('#ai-service-model');
            expect(input.getAttribute('spellcheck')).toBe('false');
            expect(input.getAttribute('autocapitalize')).toBe('off');
            expect(input.getAttribute('aria-describedby')).toBe('ai-service-model-hint');
            expect(el<HTMLLabelElement>('label[for="ai-service-model"]')).not.toBeNull();
        });

        it('is typed for a service at an address of its own, which has no list', async () => {
            await open([]);
            fixture.componentInstance.update('choice', 'OPENAI_COMPATIBLE');
            await fixture.whenStable();
            expect(el('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown')).toBeNull();
            expect(el<HTMLInputElement>('#ai-service-model').value).toBe('');
            // The list is one step away: the key.
            expect(hint()).toBe(TYPE_OR_ENTER_KEY);
        });

        it('is named in the list of services, or shown by its id when the list does not know it', async () => {
            await open([{ ...AI_SERVICE, model: 'claude-opus-5-5' }, { ...AI_SERVICE, id: 'ai-2', name: 'Other', isDefault: false }]);
            const rows = Array.from(page().querySelectorAll('[data-testid="ai-service-row"]'));
            expect(rows[0].textContent).toContain('Anthropic · Claude Opus 5.5');
            expect(rows[1].textContent).toContain('Anthropic · a-model');
        });

        it('stays as saved when a service is changed', async () => {
            await open();
            await click('ai-service-edit');
            expect(el<HTMLInputElement>('#ai-service-model').value).toBe('a-model');
            expect(hint()).toBe(UNLISTED_MODEL);
        });
    });

    describe('the account\'s own models', () => {
        const options = () => Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid="ai-service-model-option"]'))
            .map(option => option.dataset['model']);
        const status = () => el('[data-testid="ai-service-list-status"]');
        const listRequests = () => http.match(r => r.method === 'POST' && r.url.endsWith('/api/assistant/ai-services/models'));
        const accountChoice = () => el<HTMLButtonElement>('[data-testid="ai-service-list-models"] button');
        const suggestedChoice = () => el<HTMLButtonElement>('[data-testid="ai-service-suggested-models"] button');
        const COMPATIBLE = { ...AI_SERVICE, kind: 'OPENAI_COMPATIBLE' as const, baseUrl: 'https://llm.example.com/v1', model: 'house-model' };

        async function showModels(): Promise<void> {
            el<HTMLButtonElement>('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown').click();
            await fixture.whenStable();
        }

        it('are asked for only with a key', async () => {
            await open([]);
            expect(accountChoice().disabled).toBe(true);
            expect(accountChoice().title).toBe('Enter the API key first');
            await type('#ai-service-key', 'sk-typed');
            expect(accountChoice().disabled).toBe(false);
            // A key typed by hand is asked with when its field is left, or on the switch.
            expect(listRequests()).toEqual([]);
        });

        it('replace the catalog once they come, keeping its words', async () => {
            await open([]);
            await type('#ai-service-key', 'sk-typed');
            await click('ai-service-list-models');
            const [request] = listRequests();
            expect(request.request.body).toEqual({ kind: 'ANTHROPIC', baseUrl: null, apiKey: 'sk-typed' });
            expect(status().getAttribute('data-state')).toBe('loading');
            request.flush({ source: 'AI_SERVICE', models: [
                { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', createdAt: '2026-10-01T00:00:00Z' },
                { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5' },
                { id: 'claude-new-1', displayName: 'Claude New 1' },
            ] });
            await fixture.whenStable();
            // The switch says which list it is and how long; the line under the field has nothing to add.
            expect(accountChoice().getAttribute('aria-checked')).toBe('true');
            expect(accountChoice().textContent.trim()).toBe('My account · 3');
            expect(status()).toBeNull();
            await showModels();
            // Haiku and the earlier versions are not on this account; the new model is.
            expect(options()).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-new-1']);
            expect(document.body.querySelector('[data-model="claude-opus-5-5"]').textContent).toContain('Most capable, slower, higher cost');

            // Suggested brings the catalog back, and My account the list already had, without asking again.
            const offered = () => fixture.componentInstance['models']().flatMap(group => group.items.map(model => model.id));
            suggestedChoice().click();
            await fixture.whenStable();
            expect(offered()).toContain('claude-haiku-5-5');
            expect(suggestedChoice().getAttribute('aria-checked')).toBe('true');
            accountChoice().click();
            await fixture.whenStable();
            expect(offered()).not.toContain('claude-haiku-5-5');
            expect(listRequests()).toEqual([]);
        });

        it('are asked for with the stored key when a service is changed, and dropped when its address changes', async () => {
            await open([COMPATIBLE]);
            await click('ai-service-edit');
            const [request] = listRequests();
            expect(request.request.body).toEqual({ kind: 'OPENAI_COMPATIBLE', baseUrl: 'https://llm.example.com/v1', serviceId: 'ai-1' });
            expect(el<HTMLInputElement>('#ai-service-model').value).toBe('house-model');
            expect(el('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown')).toBeNull();
            request.flush({ source: 'AI_SERVICE', models: [{ id: 'house-model' }, { id: 'house-model-small' }] });
            await fixture.whenStable();
            // A service with no catalog gets a list to pick from once its own has come.
            expect(el('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown')).not.toBeNull();
            expect(el('[data-testid="ai-service-model-hint"]').textContent.trim()).toBe(IN_ACCOUNT_LIST);

            await type('#ai-service-url', 'https://other.example.com/v1');
            expect(el('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown')).toBeNull();
            expect(el('[data-testid="ai-service-model-hint"]').textContent.trim()).toBe(TYPE_OR_ENTER_KEY);
            // The stored key does not follow to the new address, so nothing can be asked until one is typed.
            expect(accountChoice().disabled).toBe(true);
        });

        it('say why they could not be listed, and the catalog stays', async () => {
            await open([]);
            await type('#ai-service-key', 'sk-typed');
            await click('ai-service-list-models');
            listRequests()[0].flush(
                { httpStatus: 422, message: 'x', errorCode: 'ModelListUnavailable', aiService: { status: 404, message: 'Not found' } },
                { status: 422, statusText: 'Unprocessable' });
            await fixture.whenStable();
            expect(status().getAttribute('data-state')).toBe('failed');
            expect(status().textContent.trim()).toBe('This AI service does not list its models. Pick one below or type its name.');
            await showModels();
            expect(options()).toContain('claude-haiku-5-5');
            // Asking again would get the same answer.
            expect(accountChoice().disabled).toBe(true);
        });

        it('of a service with no list of its own say to type the name', async () => {
            await open([]);
            fixture.componentInstance.update('choice', 'OPENAI_COMPATIBLE');
            await fixture.whenStable();
            await type('#ai-service-url', 'https://llm.example.com/v1');
            await type('#ai-service-key', 'sk-typed');
            expect(el('[data-testid="ai-service-model-hint"]').textContent.trim()).toBe(TYPE_MODEL);
            await click('ai-service-list-models');
            listRequests()[0].flush(
                { httpStatus: 422, message: 'x', errorCode: 'ModelListUnavailable' }, { status: 422, statusText: 'Unprocessable' });
            await fixture.whenStable();
            expect(status().textContent.trim()).toBe('This AI service does not list its models. Type the model\'s name as your service gives it.');
            // Said once, plainly: no hint repeating it, no red, nothing to ask again.
            expect(el('[data-testid="ai-service-model-hint"]')).toBeNull();
            expect(status().querySelector('.assistant-settings-problem')).toBeNull();
            expect(accountChoice().disabled).toBe(true);
            // Nor are there suggestions for an address of its own, so neither list is the one showing.
            expect(suggestedChoice().disabled).toBe(true);
            expect(suggestedChoice().getAttribute('aria-checked')).toBe('false');
        });

        it('say so on a server that cannot list them yet', async () => {
            await open([]);
            await type('#ai-service-key', 'sk-typed');
            await click('ai-service-list-models');
            listRequests()[0].flush('Not Found', { status: 404, statusText: 'Not Found' });
            await fixture.whenStable();
            expect(status().textContent.trim()).toBe(LIST_NOT_OFFERED);
        });

        it('come without a click when a key is pasted', async () => {
            await open([]);
            const key = el<HTMLInputElement>('#ai-service-key');
            key.value = 'sk-pasted';
            key.dispatchEvent(new Event('input'));
            key.dispatchEvent(new Event('paste', { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve));
            await fixture.whenStable();
            expect(listRequests().map(request => request.request.body)).toEqual([{ kind: 'ANTHROPIC', baseUrl: null, apiKey: 'sk-pasted' }]);
        });

        it('come when the field of a key typed by hand is left', async () => {
            await open([]);
            await type('#ai-service-key', 'sk-typed');
            el<HTMLInputElement>('#ai-service-key').dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve));
            expect(listRequests().length).toBe(1);
        });

        it('are asked again when the service changes with a key already there, and for an address once it is left', async () => {
            await open([]);
            await type('#ai-service-key', 'sk-typed');
            fixture.componentInstance.update('choice', 'OPENAI');
            await new Promise(resolve => setTimeout(resolve));
            expect(listRequests().map(request => request.request.body)).toEqual([{ kind: 'OPENAI', baseUrl: null, apiKey: 'sk-typed' }]);

            fixture.componentInstance.update('choice', 'OPENAI_COMPATIBLE');
            await fixture.whenStable();
            await type('#ai-service-url', 'https://llm.exa');
            await new Promise(resolve => setTimeout(resolve));
            // Not per keystroke of the address.
            expect(listRequests()).toEqual([]);
            await type('#ai-service-url', 'https://llm.example.com/v1');
            el<HTMLInputElement>('#ai-service-url').dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve));
            expect(listRequests().map(request => request.request.body))
                .toEqual([{ kind: 'OPENAI_COMPATIBLE', baseUrl: 'https://llm.example.com/v1', apiKey: 'sk-typed' }]);
        });

        it('are counted as the list offers them, without what cannot chat', async () => {
            await open([]);
            fixture.componentInstance.update('choice', 'OPENAI');
            await type('#ai-service-key', 'sk-typed');
            await click('ai-service-list-models');
            listRequests()[0].flush({ source: 'AI_SERVICE', models: [{ id: 'gpt-6.2-sol' }, { id: 'text-embedding-3-large' }, { id: 'tts-1' }] });
            await fixture.whenStable();
            expect(accountChoice().textContent.trim()).toBe('My account · 1');
        });

        it('are cancelled when the form moves on, so a list the user left holds nothing open', async () => {
            await open([]);
            await type('#ai-service-key', 'sk-typed');
            await click('ai-service-list-models');
            const [first] = listRequests();
            fixture.componentInstance.update('choice', 'OPENAI');
            expect(first.cancelled).toBe(true);
            const [second] = listRequests();
            fixture.componentInstance.cancel();
            expect(second.cancelled).toBe(true);
        });

        it('are not asked for at once at an address of the user\'s own kept from before', async () => {
            await open([]);
            fixture.componentInstance.update('choice', 'OPENAI_COMPATIBLE');
            await fixture.whenStable();
            await type('#ai-service-url', 'https://a.example/v1');
            fixture.componentInstance.update('choice', 'ANTHROPIC');
            await type('#ai-service-key', 'sk-ant-typed');
            fixture.componentInstance.update('choice', 'OPENAI_COMPATIBLE');
            await new Promise(resolve => setTimeout(resolve));
            // The address is back in view; the key goes there only once its field is left.
            expect(listRequests()).toEqual([]);
        });

        it('keep the field the user is typing in when they arrive', async () => {
            await open([]);
            fixture.componentInstance.update('choice', 'OPENROUTER');
            await type('#ai-service-key', 'sk-or-typed');
            const field = el<HTMLInputElement>('#ai-service-model');
            await click('ai-service-list-models');
            listRequests()[0].flush({ source: 'AI_SERVICE', models: [{ id: 'qwen/qwen3-coder' }] });
            await fixture.whenStable();
            expect(el<HTMLInputElement>('#ai-service-model')).toBe(field);
            expect(el('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown')).not.toBeNull();
        });

        it('say so when none of what came can chat', async () => {
            await open([]);
            await type('#ai-service-key', 'sk-typed');
            await click('ai-service-list-models');
            listRequests()[0].flush({ source: 'AI_SERVICE', models: [{ id: 'text-embedding-x' }] });
            await fixture.whenStable();
            expect(accountChoice().textContent.trim()).toBe('My account · 0');
            expect(status().textContent.trim()).toBe('Your AI service listed no models the assistant can use. Type one.');
        });

        it('that refuse the key say so under the key, not under the model', async () => {
            await open([]);
            await type('#ai-service-key', 'sk-wrong');
            await click('ai-service-list-models');
            listRequests()[0].flush(
                { httpStatus: 422, message: 'x', errorCode: 'AiServiceRejectedKey' }, { status: 422, statusText: 'Unprocessable' });
            await fixture.whenStable();
            expect(el('[data-testid="ai-service-key-problem"]').textContent.trim()).toBe('Your AI service refused this key. Check it, or get a new one.');
            expect(status()).toBeNull();
        });

        it('that answer for a key the form has moved on from are dropped', async () => {
            await open([]);
            await type('#ai-service-key', 'sk-first');
            await click('ai-service-list-models');
            const [first] = listRequests();
            await type('#ai-service-key', 'sk-second');
            expect(first.cancelled).toBe(true);
            expect(fixture.componentInstance['accountModels']().state).toBe('idle');
            await showModels();
            expect(options()).not.toContain('claude-new-1');
        });
    });

    describe('open models', () => {
        const options = () => Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid="ai-service-model-option"]'));
        const listRequests = () => http.match(r => r.method === 'POST' && r.url.endsWith('/api/assistant/ai-services/models'));

        it('reach Qwen at Alibaba\'s address, saved as an OpenAI-compatible service', async () => {
            await open([]);
            fixture.componentInstance.update('choice', 'QWEN');
            await fixture.whenStable();
            expect(el<HTMLInputElement>('#ai-service-url').value).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
            expect(el<HTMLInputElement>('#ai-service-model').value).toBe('qwen-plus');
            expect(el('[data-testid="ai-service-model-hint"]').textContent).toContain('Qwen Plus · Recommended');
            await type('#ai-service-name', 'Qwen');
            await type('#ai-service-key', 'sk-q');
            await click('ai-service-save');
            const create = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/assistant/ai-services'));
            expect(create.request.body).toEqual({
                kind: 'OPENAI_COMPATIBLE', name: 'Qwen', model: 'qwen-plus',
                baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', isDefault: true, apiKey: 'sk-q',
            });
        });

        it('on OpenRouter come from the account\'s list, grouped and described by family', async () => {
            await open([]);
            fixture.componentInstance.update('choice', 'OPENROUTER');
            await fixture.whenStable();
            expect(el<HTMLInputElement>('#ai-service-url').value).toBe('https://openrouter.ai/api/v1');
            expect(el('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown')).toBeNull();
            await type('#ai-service-key', 'sk-or');
            await click('ai-service-list-models');
            listRequests()[0].flush({ source: 'AI_SERVICE', models: [
                { id: 'qwen/qwen3-coder', displayName: 'Qwen: Qwen3 Coder' },
                { id: 'deepseek/deepseek-chat' },
                { id: 'anthropic/claude-x' },
            ] });
            await fixture.whenStable();
            el<HTMLButtonElement>('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown').click();
            await fixture.whenStable();
            const groups = Array.from(document.body.querySelectorAll('.assistant-model-group')).map(group => group.textContent.trim());
            expect(groups).toEqual(['Open models', 'Other models']);
            expect(el('[data-testid="ai-service-list-status"]').textContent.trim()).toBe('Only models that can use tools are shown.');
            const coder = options().find(option => option.dataset['model'] === 'qwen/qwen3-coder');
            expect(coder.textContent).toContain('Made for code');
            // A row with no name of its own is titled by its id without the maker, and the id stays beside it.
            const chat = options().find(option => option.dataset['model'] === 'deepseek/deepseek-chat');
            expect(chat.querySelector('.assistant-model-option-name').textContent.trim()).toBe('deepseek-chat');
            expect(chat.querySelector('.assistant-model-option-id').textContent.trim()).toBe('deepseek/deepseek-chat');
            // The line under a picked open model says whose it is.
            fixture.componentInstance.update('model', 'qwen/qwen3-coder');
            await fixture.whenStable();
            expect(el('[data-testid="ai-service-model-hint"]').textContent).toContain('Open model by Alibaba (Qwen) · Made for code');
        });

        it('keep their host when a saved service is changed, and name it in the list', async () => {
            const saved = { ...AI_SERVICE, kind: 'OPENAI_COMPATIBLE' as const, baseUrl: 'https://openrouter.ai/api/v1', model: 'qwen/qwen3-coder' };
            await open([saved]);
            expect(el('[data-testid="ai-service-row"]').textContent).toContain('OpenRouter · qwen/qwen3-coder');
            await click('ai-service-edit');
            expect(fixture.componentInstance['form']().choice).toBe('OPENROUTER');
            // Its own URL again: the address goes empty and the stored key no longer follows.
            fixture.componentInstance.update('choice', 'OPENAI_COMPATIBLE');
            await fixture.whenStable();
            expect(el<HTMLInputElement>('#ai-service-url').value).toBe('');
        });
    });

    it('keeps the stored key when a change leaves it empty', async () => {
        await open();
        await click('ai-service-edit');
        await type('#ai-service-model', 'm-2');
        await click('ai-service-save');
        const update = http.expectOne(r => r.method === 'PUT' && r.url.endsWith('/api/assistant/ai-services/ai-1'));
        expect(update.request.body.apiKey).toBeUndefined();
        expect(update.request.body.model).toBe('m-2');
    });

    // The server allows http to the hosts it trusts, so the form leaves that to it.
    it('sends an OpenAI-compatible service at an http address, and words the server\'s refusal', async () => {
        await open([]);
        fixture.componentInstance.update('choice', 'OPENAI_COMPATIBLE');
        await fixture.whenStable();
        await type('#ai-service-name', 'Local');
        await type('#ai-service-model', 'llama');
        await type('#ai-service-key', 'k');
        await type('#ai-service-url', 'http://10.0.0.1');
        await click('ai-service-save');
        const create = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/assistant/ai-services'));
        expect(create.request.body.baseUrl).toBe('http://10.0.0.1');
        create.flush({ httpStatus: 400, message: 'Validation failed', fieldErrors: [{ field: 'baseUrl', errorCode: 'Pattern' }] },
            { status: 400, statusText: 'Bad Request' });
        await fixture.whenStable();
        expect(page().textContent).toContain('http only to hosts it is set up to trust');
    });

    it('asks for the key again when the kind or address changes, and offers the way back', async () => {
        await open([{ ...AI_SERVICE, keyHint: 'a1b2' }]);
        await click('ai-service-edit');
        http.match(r => r.url.endsWith('/api/assistant/ai-services/models'));
        fixture.componentInstance.update('choice', 'OPENAI_COMPATIBLE');
        await fixture.whenStable();
        await type('#ai-service-url', 'https://llm.example.com/v1');
        expect(el('[data-testid="ai-service-saved-key"]')).toBeNull();
        expect(el('[data-testid="ai-service-key-required"]').textContent)
            .toContain('The saved key was for Anthropic. Enter a key for llm.example.com.');
        expect(page().textContent).toContain('Enter the API key for llm.example.com.');
        expect(el<HTMLButtonElement>('[data-testid="ai-service-save"] button').disabled).toBe(true);

        await click('ai-service-back-to-saved-key');
        expect(fixture.componentInstance['form']().choice).toBe('ANTHROPIC');
        expect(el('[data-testid="ai-service-saved-key-shown"]').textContent.trim()).toBe('•••• a1b2');
        // The account's list is asked with the saved key again.
        const [request] = http.match(r => r.url.endsWith('/api/assistant/ai-services/models'));
        expect(request.request.body).toEqual({ kind: 'ANTHROPIC', baseUrl: null, serviceId: 'ai-1' });
        await fixture.whenStable();
        expect(document.activeElement).toBe(el('[data-testid="ai-service-replace-key"] button'));
    });

    it('takes back the saved model with the saved key when the other service only brought its own', async () => {
        await open([{ ...AI_SERVICE, model: 'claude-sonnet-5-5' }]);
        await click('ai-service-edit');
        fixture.componentInstance.update('choice', 'OPENAI');
        await fixture.whenStable();
        expect(fixture.componentInstance['form']().model).not.toBe('claude-sonnet-5-5');
        await click('ai-service-back-to-saved-key');
        expect(fixture.componentInstance['form']().model).toBe('claude-sonnet-5-5');

        fixture.componentInstance.update('choice', 'OPENAI');
        await fixture.whenStable();
        await type('#ai-service-model', 'my-own-model');
        await click('ai-service-back-to-saved-key');
        expect(fixture.componentInstance['form']().model).toBe('my-own-model');
    });

    describe('a saved key', () => {
        const SAVED = { ...AI_SERVICE, keyHint: 'a1b2', keySavedAt: '2026-12-03T10:00:00Z' };
        const modelLists = () => http.match(r => r.url.endsWith('/api/assistant/ai-services/models'));

        it('is shown as its last four characters and when it was saved, never in an input', async () => {
            await open([SAVED]);
            await click('ai-service-edit');
            expect(el('#ai-service-key')).toBeNull();
            expect(page().querySelector('[data-testid="ai-service-form"] input[type="password"]')).toBeNull();
            expect(el('[data-testid="ai-service-saved-key-shown"]').textContent.trim()).toBe('•••• a1b2');
            const group = el('[data-testid="ai-service-saved-key"]');
            expect(group.getAttribute('role')).toBe('group');
            expect(el(`#${group.getAttribute('aria-labelledby')}`).textContent.trim()).toBe('API key');
            expect(group.textContent).toContain('2026');
            expect(el('[data-testid="ai-service-saved-key-spoken"]').textContent).toContain('Saved key ending in a 1 b 2, saved');
            expect(el('[data-testid="ai-service-replace-key"]').textContent.trim()).toBe('Replace key');
        });

        it('of a service saved before the server kept its end says only that one is saved', async () => {
            await open();
            await click('ai-service-edit');
            expect(el('[data-testid="ai-service-saved-key-shown"]').textContent.trim()).toBe('Saved key');
            expect(el('[data-testid="ai-service-saved-key-spoken"]').textContent.trim()).toBe('A key is saved');
            expect(el('.assistant-saved-key-date')).toBeNull();
        });

        it('is told apart on its row by its end', async () => {
            await open([SAVED]);
            expect(el('[data-testid="ai-service-row-key"]').textContent.trim()).toBe('•••• a1b2');
        });

        it('is replaced from an empty input, which no password manager fills, with the saved one kept until Save', async () => {
            await open([SAVED]);
            await click('ai-service-edit');
            await click('ai-service-replace-key');
            const input = el<HTMLInputElement>('#ai-service-key');
            expect(input.value).toBe('');
            expect(document.activeElement).toBe(input);
            expect(input.getAttribute('autocomplete')).toBe('off');
            expect(input.hasAttribute('data-1p-ignore')).toBe(true);
            expect(input.getAttribute('data-lpignore')).toBe('true');
            expect(input.hasAttribute('data-bwignore')).toBe(true);
            expect(el(`#${input.getAttribute('aria-describedby')}`).textContent).toContain(SAVED_KEY_STAYS);
            expect(page().textContent).toContain(ENTER_NEW_KEY);
            expect(el<HTMLButtonElement>('[data-testid="ai-service-save"] button').disabled).toBe(true);

            modelLists();
            await type('#ai-service-key', 'sk-ant-new');
            await click('ai-service-save');
            const update = http.expectOne(r => r.method === 'PUT' && r.url.endsWith('/api/assistant/ai-services/ai-1'));
            expect(update.request.body.apiKey).toBe('sk-ant-new');
        });

        it('lists the account\'s models with the new key, and with the saved one again when it is kept', async () => {
            await open([SAVED]);
            await click('ai-service-edit');
            expect(modelLists().map(r => r.request.body)).toEqual([{ kind: 'ANTHROPIC', baseUrl: null, serviceId: 'ai-1' }]);
            await click('ai-service-replace-key');
            const key = el<HTMLInputElement>('#ai-service-key');
            key.dispatchEvent(new Event('paste', { bubbles: true }));
            await type('#ai-service-key', 'sk-ant-new');
            await new Promise(resolve => setTimeout(resolve));
            expect(modelLists().map(r => r.request.body)).toEqual([{ kind: 'ANTHROPIC', baseUrl: null, apiKey: 'sk-ant-new' }]);

            await click('ai-service-keep-saved-key');
            expect(el('#ai-service-key')).toBeNull();
            expect(modelLists().map(r => r.request.body)).toEqual([{ kind: 'ANTHROPIC', baseUrl: null, serviceId: 'ai-1' }]);
            await fixture.whenStable();
            expect(document.activeElement).toBe(el('[data-testid="ai-service-replace-key"] button'));

            await click('ai-service-save');
            const update = http.expectOne(r => r.method === 'PUT' && r.url.endsWith('/api/assistant/ai-services/ai-1'));
            expect(update.request.body.apiKey).toBeUndefined();
        });

        it('still names the service a new key\'s prefix belongs to', async () => {
            await open([SAVED]);
            await click('ai-service-edit');
            await click('ai-service-replace-key');
            await type('#ai-service-key', 'sk-or-v1-abc');
            expect(el('[data-testid="ai-service-key-suggestion"]').textContent).toContain('This looks like an OpenRouter key.');
        });

        it('that its service refuses says so beside Replace key', async () => {
            await open([SAVED]);
            await click('ai-service-edit');
            modelLists()[0].flush(
                { httpStatus: 422, message: 'x', errorCode: 'AiServiceRejectedKey' }, { status: 422, statusText: 'Unprocessable' });
            await fixture.whenStable();
            expect(el('[data-testid="ai-service-key-problem"]').textContent.trim())
                .toBe('Anthropic refused the saved key. Replace it to go on.');
            expect(el('[data-testid="ai-service-replace-key"]')).not.toBeNull();
        });

        it('is described in words, with no date when none was kept', () => {
            expect(savedKeyView({ keyHint: null, keySavedAt: null })).toEqual({ shown: 'Saved key', date: null, spoken: 'A key is saved' });
            const view = savedKeyView({ keyHint: 'Zz_9', keySavedAt: '2026-12-03T10:00:00Z' });
            expect(view.shown).toBe('•••• Zz_9');
            expect(view.date).toMatch(/^Saved .*2026$/);
        });
    });

    it('says how a new key is kept', async () => {
        await open([]);
        expect(el('[data-testid="ai-service-key-hint"]').textContent).toContain(NEW_KEY_HINT);
        expect(el('[data-testid="ai-service-keep-saved-key"]')).toBeNull();
    });

    it('shows what a failed test said', async () => {
        await open();
        await click('ai-service-test');
        http.expectOne(r => r.url.endsWith('/ai-services/ai-1/test')).flush(
            { httpStatus: 422, message: 'x', errorCode: 'AiServiceRejectedKey', aiService: { status: 401, message: 'invalid key' } },
            { status: 422, statusText: 'Unprocessable' });
        await fixture.whenStable();
        const result = el('[data-testid="ai-service-test-result"]');
        expect(result.getAttribute('data-state')).toBe('failed');
        expect(result.textContent).toContain('invalid key');
    });

    it('deletes one only once confirmed', async () => {
        await open();
        await click('ai-service-delete');
        http.expectNone(r => r.method === 'DELETE');
        await click('ai-service-delete-confirm');
        http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/ai-services/ai-1')).flush(null);
    });

    describe('the buckets the assistant may read', () => {
        const OTHER = { ...AI_SERVICE, id: 'ai-2', name: 'Home', kind: 'OPENAI' as const, isDefault: false };
        const permission = (id: string, aiServiceId: string, bucket: string): BucketPermission =>
            ({ id, aiServiceId, connectionId: 'c-1', bucket, createdAt: '2026-12-01T00:00:00Z' });
        const groups = () => Array.from(page().querySelectorAll<HTMLElement>('[data-testid="bucket-permission-group"]'));
        const spoken = (element: Element) => element.textContent.replace(/\s+/g, ' ').trim();

        it('lists them by AI service, named as the cards name it', async () => {
            await open([{ ...AI_SERVICE, runBy: 'Anthropic' }, OTHER], [permission('p-1', 'ai-2', 'photos'),
                permission('p-2', 'ai-1', 'logs'), permission('p-3', 'ai-1', 'media')]);
            // The second has no runBy, as from an older server: its kind stands in.
            expect(groups().map(group => group.querySelector('h4').textContent)).toEqual(['Work · Anthropic', 'Home · OpenAI']);
            expect(spoken(el('[data-testid="bucket-permission-sent-stays"]'))).toBe('Stopping does not delete what was already sent.');
            expect(Array.from(groups()[0].querySelectorAll('[data-testid="bucket-permission-row"] > span')).map(spoken))
                .toEqual(['Main › logs', 'Main › media']);
            expect(el('[data-testid="bucket-permission-empty"]')).toBeNull();
        });

        it('stops reading one', async () => {
            await open([AI_SERVICE], [permission('p-1', 'ai-1', 'photos')]);
            expect(spoken(el('[data-testid="bucket-permission-remove"]'))).toBe('Stop reading');
        });

        it('says how the list fills when it is empty', async () => {
            await open([AI_SERVICE], []);
            expect(spoken(el('[data-testid="bucket-permission-empty"]'))).toBe('None yet. The assistant asks the first time it needs a bucket.');
            expect(el('[data-testid="bucket-permission-sent-stays"]')).toBeNull();
        });

        it('removes one once stopped', async () => {
            await open([AI_SERVICE], [permission('p-1', 'ai-1', 'photos')]);
            await click('bucket-permission-remove');
            http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/api/assistant/bucket-permissions/p-1')).flush(null);
            await fixture.whenStable();
            expect(el('[data-testid="bucket-permission-row"]')).toBeNull();
            expect(el('[data-testid="bucket-permission-empty"]')).not.toBeNull();
        });

        it('says when reading could not be stopped, and keeps the row', async () => {
            await open([AI_SERVICE], [permission('p-1', 'ai-1', 'photos')]);
            await click('bucket-permission-remove');
            http.expectOne(r => r.method === 'DELETE').flush({ httpStatus: 500, message: 'x' }, { status: 500, statusText: 'Error' });
            await fixture.whenStable();
            expect(el('[data-testid="bucket-permission-row"]')).not.toBeNull();
            expect(page().textContent).toContain('Reading could not be stopped. Try again.');
        });

        it('drops a deleted AI service\'s buckets with it', async () => {
            await open([AI_SERVICE], [permission('p-1', 'ai-1', 'photos')]);
            await click('ai-service-delete');
            await click('ai-service-delete-confirm');
            http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/ai-services/ai-1')).flush(null);
            await fixture.whenStable();
            expect(el('[data-testid="bucket-permission-row"]')).toBeNull();
        });

        it('offers no "don\'t ask again" for changes', async () => {
            await open();
            expect(page().textContent).not.toContain('don\'t ask');
            expect(el('[data-testid="consent-list"]')).toBeNull();
        });

        it('groups in the order the services are listed, a service it does not know last', () => {
            expect(bucketPermissionGroups([permission('p-1', 'gone', 'x'), permission('p-2', 'ai-1', 'y')], [AI_SERVICE], () => null)
                .map(group => [group.label, group.rows.map(row => row.connectionName)]))
                .toEqual([['Work · Anthropic', ['A connection']], ['An AI service', ['A connection']]]);
        });
    });

    describe('the form', () => {
        const rows = () => Array.from(page().querySelectorAll<HTMLElement>('[data-testid="ai-service-row"]'));

        it('names a new service after its kind until the user names it', async () => {
            await open([]);
            expect(el<HTMLInputElement>('#ai-service-name').value).toBe('Anthropic');
            fixture.componentInstance.update('choice', 'OPENROUTER');
            await fixture.whenStable();
            expect(el<HTMLInputElement>('#ai-service-name').value).toBe('OpenRouter');
            fixture.componentInstance.update('choice', 'OPENAI_COMPATIBLE');
            await fixture.whenStable();
            expect(el<HTMLInputElement>('#ai-service-name').value).toBe('My AI service');
            await type('#ai-service-name', 'Lab');
            fixture.componentInstance.update('choice', 'OPENAI');
            await fixture.whenStable();
            expect(el<HTMLInputElement>('#ai-service-name').value).toBe('Lab');
        });

        it('asks for the key before the model, and the name last', async () => {
            await open([]);
            const order = Array.from(page().querySelectorAll('[data-testid="ai-service-form"] label')).map(label => label.getAttribute('for'));
            expect(order.indexOf('ai-service-key')).toBeLessThan(order.indexOf('ai-service-model'));
            expect(order.indexOf('ai-service-model')).toBeLessThan(order.indexOf('ai-service-name'));
        });

        it('offers the service a key\'s prefix names', async () => {
            await open([]);
            await type('#ai-service-key', 'sk-or-v1-abc');
            const suggestion = el('[data-testid="ai-service-key-suggestion"]');
            expect(suggestion.textContent).toContain('This looks like an OpenRouter key.');
            await click('ai-service-use-suggested');
            expect(fixture.componentInstance['form']().choice).toBe('OPENROUTER');
            expect(el('[data-testid="ai-service-key-suggestion"]')).toBeNull();
            // The key is kept and asked with at the new service.
            await new Promise(resolve => setTimeout(resolve));
            const [request] = http.match(r => r.url.endsWith('/api/assistant/ai-services/models'));
            expect(request.request.body).toEqual({ kind: 'OPENAI_COMPATIBLE', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-v1-abc' });
        });

        it('opens a saved service under its own row, and a new one at the top', async () => {
            await open([AI_SERVICE, { ...AI_SERVICE, id: 'ai-2', name: 'Other', isDefault: false }]);
            el<HTMLButtonElement>('[data-testid="ai-service-row"][data-service="Other"] [data-testid="ai-service-edit"] button').click();
            await fixture.whenStable();
            expect(rows()[1].querySelector('[data-testid="ai-service-form"]')).not.toBeNull();
            expect(rows()[0].querySelector('[data-testid="ai-service-form"]')).toBeNull();
            expect(el('[data-testid="assistant-settings"]').classList).toContain('assistant-settings-form-open');
            // One form at a time: Add waits until this one is done.
            expect(el('[data-testid="ai-service-add"]')).toBeNull();
            fixture.componentInstance.cancel();
            await fixture.whenStable();
            await click('ai-service-add');
            expect(page().querySelectorAll('[data-testid="ai-service-form"]').length).toBe(1);
            expect(el('[data-testid="ai-service-row"] [data-testid="ai-service-form"]')).toBeNull();
        });

        it('puts the model a service is saved with first, even an earlier version', async () => {
            await open([{ ...AI_SERVICE, model: 'claude-opus-5' }]);
            await click('ai-service-edit');
            http.match(r => r.url.endsWith('/api/assistant/ai-services/models'));
            el<HTMLButtonElement>('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown').click();
            await fixture.whenStable();
            const groups = Array.from(document.body.querySelectorAll('.assistant-model-group')).map(group => group.textContent.trim());
            expect(groups[0]).toBe('In use');
            const ids = Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid="ai-service-model-option"]')).map(o => o.dataset['model']);
            expect(ids[0]).toBe('claude-opus-5');
            expect(ids.filter(id => id === 'claude-opus-5').length).toBe(1);
            expect(document.body.querySelector('[data-testid="ai-service-earlier-hidden"]').textContent).toContain('2 earlier versions');
        });

        it('keeps a saved model no list knows pickable, under In use, without counting it as the account\'s', async () => {
            await open([{ ...AI_SERVICE, model: 'my-own-model' }]);
            await click('ai-service-edit');
            http.match(r => r.url.endsWith('/api/assistant/ai-services/models'))[0]
                .flush({ source: 'AI_SERVICE', models: [{ id: 'claude-sonnet-5-5' }] });
            await fixture.whenStable();
            expect(el('[data-testid="ai-service-list-models"] button').textContent.trim()).toBe('My account · 1');
            expect(el('[data-testid="ai-service-model-hint"]').textContent.trim()).toBe(UNLISTED_MODEL);
            el<HTMLButtonElement>('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown').click();
            await fixture.whenStable();
            const groups = Array.from(document.body.querySelectorAll('.assistant-model-group')).map(group => group.textContent.trim());
            expect(groups[0]).toBe('In use');
            expect(document.body.querySelector<HTMLElement>('[data-testid="ai-service-model-option"]').dataset['model']).toBe('my-own-model');
        });

        it('keeps a saved dated snapshot as it is, with its alias\'s name', async () => {
            await open([{ ...AI_SERVICE, model: 'claude-haiku-4-5-20251001' }]);
            await click('ai-service-edit');
            http.match(r => r.url.endsWith('/api/assistant/ai-services/models'));
            el<HTMLButtonElement>('[data-testid="ai-service-model-picker"] .p-autocomplete-dropdown').click();
            await fixture.whenStable();
            const first = document.body.querySelector<HTMLElement>('[data-testid="ai-service-model-option"]');
            expect(first.dataset['model']).toBe('claude-haiku-4-5-20251001');
            (first.closest('[role="option"]') as HTMLElement).click();
            await fixture.whenStable();
            expect(fixture.componentInstance['form']().model).toBe('claude-haiku-4-5-20251001');
        });

        it('asks once more before a service is deleted, from a labelled icon', async () => {
            await open();
            expect(el('[data-testid="ai-service-delete"] button').getAttribute('aria-label')).toBe('Delete Work');
            await click('ai-service-delete');
            await click('ai-service-delete-confirm');
            http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/api/assistant/ai-services/ai-1'));
        });

        it('marks a test\'s answer on the row, and offers another model when tools are refused', async () => {
            await open();
            await click('ai-service-test');
            http.expectOne(r => r.url.endsWith('/ai-services/ai-1/test')).flush(
                { httpStatus: 422, message: 'x', errorCode: 'ToolsUnsupported' }, { status: 422, statusText: 'Unprocessable' });
            await fixture.whenStable();
            expect(el('[data-testid="ai-service-tools-no"]').textContent).toContain('Can\'t use tools');
            // Said where it is fixed, so it does not send the user to AI services.
            expect(el('[data-testid="ai-service-test-result"]').textContent).toContain('This model cannot use tools, which the assistant needs.');
            expect(el('[data-testid="ai-service-test-result"]').textContent).not.toContain('in AI services');
            await click('ai-service-change-model');
            expect(fixture.componentInstance['form']().id).toBe('ai-1');
        });

        it('marks a passed test on the row', async () => {
            await open();
            await click('ai-service-test');
            http.expectOne(r => r.url.endsWith('/ai-services/ai-1/test')).flush({ toolsSupported: true, model: 'a-model' });
            await fixture.whenStable();
            expect(el('[data-testid="ai-service-tools-ok"]').textContent).toContain('Can use tools');
        });
    });
});
