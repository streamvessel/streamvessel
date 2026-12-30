import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ButtonModule } from 'primeng/button';
import { MessageService } from 'primeng/api';
import { AssistantApiService } from '../api/assistant-api.service';
import { AssistantContextService } from '../assistant-context.service';
import { COPY_CARD, DELETE_CARD, READ_CARD, STORAGE_CLASS_CARD } from '../assistant-testing';
import { ChatToolCall, choiceOf, NotRun } from '../chat/chat-rows';
import { OldVersionDaysModule } from '../../versioning-requests/old-version-days.component';
import { VERSIONING_WARNING } from '../../versioning-requests/versioning-requests.service';
import { AssistantPlaces } from '../places/assistant-places.service';
import { Place } from '../places/place';
import { PlaceLinksComponent } from '../places/place-links.component';
import { CardTextComponent } from './card-text.component';
import { ConfirmChangeCardComponent } from './confirm-change-card.component';
import { ConfirmChangeOffersComponent } from './confirm-change-offers.component';
import { CONFIRM_CHANGE_ARGS, ConfirmChangeResult, UNREADABLE_CARD } from './confirm-change';

describe('ConfirmChangeCardComponent', () => {
    let fixture: ComponentFixture<ConfirmChangeCardComponent>;
    let http: HttpTestingController;
    let answers: ConfirmChangeResult[];
    let opened: Place[];
    /** The connection's provider documents no versioning (the endpoint kit's fact). */
    let lacksVersioning: boolean;
    /** The connection's provider, as the storage class notes know it. */
    let notedProvider: string | null;

    beforeEach(() => {
        TestBed.configureTestingModule({
            declarations: [ConfirmChangeCardComponent, ConfirmChangeOffersComponent, CardTextComponent, PlaceLinksComponent],
            imports: [CommonModule, FormsModule, ButtonModule, OldVersionDaysModule],
            providers: [provideHttpClient(), provideHttpClientTesting(), AssistantApiService, MessageService,
                { provide: AssistantContextService, useValue: { lacksVersioning: () => lacksVersioning, notedProvider: () => notedProvider } },
                { provide: AssistantPlaces, useValue: { open: (place: Place) => opened.push(place) } }],
        });
        http = TestBed.inject(HttpTestingController);
        answers = [];
        opened = [];
        lacksVersioning = false;
        notedProvider = null;
    });

    afterEach(() => http.verify());

    async function show(args: Record<string, unknown> | null, status: ChatToolCall['status'] = 'executing',
                        result?: string, writeNotRun?: NotRun): Promise<void> {
        fixture = TestBed.createComponent(ConfirmChangeCardComponent);
        fixture.componentRef.setInput('toolCall', {
            id: 'call-1', name: 'confirm_change', status, args: args ?? {}, result,
            // As `chatRows` reads it off the result.
            choice: choiceOf(result), writeNotRun,
        } satisfies ChatToolCall);
        fixture.componentInstance.respond.subscribe(answer => answers.push(answer));
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    }

    const page = () => fixture.nativeElement as HTMLElement;
    const card = () => page().querySelector<HTMLElement>('[data-testid="confirm-change-card"]');
    // As read: without the word joiner that holds a file's eye to its link.
    const spoken = (element: Element | null) => element?.textContent?.replace(/\u2060/g, '').replace(/\s+/g, ' ').trim() ?? null;
    const text = (testId: string) => spoken(page().querySelector(`[data-testid="${testId}"]`));
    const all = (testId: string) => Array.from(page().querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`));
    const choices = () => all('confirm-change-choice').map(choice => ({
        id: choice.dataset['choice'], label: spoken(choice), style: choice.dataset['style'],
        danger: !!choice.querySelector('.p-button-danger'),
    }));
    async function click(selector: string): Promise<void> {
        page().querySelector<HTMLButtonElement>(`${selector} button`).click();
        await fixture.whenStable();
        fixture.detectChanges();
    }
    const choose = (id: string) => click(`[data-choice="${id}"]`);

    describe('a read card', () => {
        it('shows the server\'s title and lines, the bucket a link, the names as values', async () => {
            await show(READ_CARD);
            expect(text('confirm-change-title')).toBe('Note: Let the assistant read photos?');
            expect(all('confirm-change-line').map(spoken)).toEqual([
                'File names and contents it reads there are sent to Work (Claude) · Anthropic.',
                'Asked once for this bucket. You can stop it in settings, but what was sent stays sent.',
            ]);
            const values = all('card-value');
            expect(values.map(value => value.tagName)).toEqual(['BDI', 'BDI']);
            expect(values.map(value => value.title)).toEqual(['photos', 'Work (Claude) · Anthropic']);
            expect(card().dataset['tone']).toBe('INFO');
            expect(card().querySelector('.confirm-change-tone').classList).toContain('pi-info-circle');
            expect(card().querySelector<HTMLElement>('[data-testid="confirm-change-tone"]').dataset['icon']).toBe('info');
        });

        it('links the bucket to its place', async () => {
            await show(READ_CARD);
            page().querySelector<HTMLButtonElement>('[data-testid="confirm-change-title"] [data-testid="assistant-place"]').click();
            expect(opened).toEqual([{ connectionId: 'c-1', bucket: 'photos', path: '' }]);
        });

        it('draws the choices in order, and answers with the one chosen', async () => {
            await show(READ_CARD);
            expect(choices()).toEqual([
                { id: 'ALLOW', label: 'Allow reading', style: 'PRIMARY', danger: false },
                { id: 'DENY', label: 'Don\'t allow', style: 'PLAIN', danger: false },
            ]);
            await choose('ALLOW');
            expect(answers).toEqual([{ confirmationId: 'c1', choice: 'ALLOW' }]);
        });

        it('is a group named by its title, and takes the focus itself as it comes up asking', async () => {
            await show(READ_CARD);
            await new Promise(resolve => setTimeout(resolve));
            expect(card().getAttribute('role')).toBe('group');
            expect(card().getAttribute('aria-label')).toBe('Let the assistant read photos?');
            expect(document.activeElement).toBe(card());
        });

        it('folds to one row once answered, saying what was decided, and opens to the question', async () => {
            await show(READ_CARD, 'complete', JSON.stringify({ confirmationId: 'c1', choice: 'DENY' }));
            expect(text('confirm-change-summary')).toBe('Not allowed. Nothing was read. Show the question');
            expect(text('confirm-change-outcome')).toBe('Not allowed. Nothing was read.');
            expect(page().querySelector('[data-testid="confirm-change-summary"] [data-testid="confirm-change-tone"]')).not.toBeNull();
            expect(page().querySelector('[data-testid="confirm-change-title"]')).toBeNull();
            expect(page().querySelector('[data-testid="confirm-change-summary"]').getAttribute('aria-expanded')).toBe('false');
            page().querySelector<HTMLButtonElement>('[data-testid="confirm-change-summary"]').click();
            fixture.detectChanges();
            expect(text('confirm-change-title')).toBe('Note: Let the assistant read photos?');
            expect(all('confirm-change-line').length).toBe(2);
            expect(all('confirm-change-choice')).toEqual([]);
            expect(page().querySelector('[data-testid="confirm-change-summary"]').getAttribute('aria-expanded')).toBe('true');
        });

        it('reads the answer of a card from before choices', async () => {
            await show(READ_CARD, 'complete', JSON.stringify({ confirmationId: 'c1', decision: 'ALLOW' }));
            expect(text('confirm-change-outcome')).toBe('Allowed: the assistant may read photos.');
        });

        it('says a card the user moved on from was skipped, and changed nothing', async () => {
            await show(READ_CARD, 'complete', JSON.stringify({ confirmationId: 'c1', decision: 'NO_ANSWER' }));
            expect(text('confirm-change-outcome')).toBe('Skipped: you sent a new message. Nothing was changed.');
        });
    });

    describe('a copy card', () => {
        it('warns in the danger tone, lists the files, and draws Copy as the danger choice', async () => {
            await show(COPY_CARD);
            expect(text('confirm-change-title')).toBe('Danger: Copy 1 file from private to public-site?');
            expect(all('confirm-change-line').map(spoken)).toEqual([
                'Anyone on the internet can open files in public-site.',
                'The assistant may not read private. Once these files are in public-site, it can read them and send them to Work (Claude) · Anthropic.',
            ]);
            expect(card().dataset['tone']).toBe('DANGER');
            expect(card().querySelector<HTMLElement>('[data-testid="confirm-change-tone"]').dataset['icon']).toBe('danger');
            expect(card().querySelector('svg.confirm-change-tone-filled')).not.toBeNull();
            expect(text('confirm-change-list')).toBe('passport.pdf');
            expect(all('confirm-change-more')).toEqual([]);
            expect(choices()).toEqual([
                { id: 'ALLOW', label: 'Copy', style: 'DANGER', danger: true },
                { id: 'DENY', label: 'Don\'t copy', style: 'PLAIN', danger: false },
            ]);
        });

        it('never puts the focus on the danger choice', async () => {
            await show(COPY_CARD);
            await new Promise(resolve => setTimeout(resolve));
            expect(document.activeElement).toBe(card());
            expect(page().querySelector('[data-choice="ALLOW"] button')).not.toBe(document.activeElement);
        });

        it('links a listed file to its place, with its eye', async () => {
            await show(COPY_CARD);
            const list = page().querySelector('[data-testid="confirm-change-list"]');
            expect(list.querySelector('[data-testid="assistant-place"]').getAttribute('data-path')).toBe('passport.pdf');
            list.querySelector<HTMLButtonElement>('[data-testid="assistant-place-view"]').click();
            expect(opened).toEqual([{ connectionId: 'c-1', bucket: 'private', path: 'passport.pdf' }]);
        });

        it('says when the copy was allowed but then not done', async () => {
            await show(COPY_CARD, 'complete', JSON.stringify({ confirmationId: 'c2', choice: 'ALLOW' }),
                { kind: 'REFUSED', why: 'Access denied.' });
            expect(text('confirm-change-outcome')).toBe('Allowed, but not done: Access denied.');
        });
    });

    describe('a delete card', () => {
        it('shows its facts, a fact without a label as its value alone, the first folders and how many more', async () => {
            await show(DELETE_CARD);
            expect(Array.from(page().querySelectorAll('[data-testid="confirm-change-facts"] dt, [data-testid="confirm-change-facts"] dd'))
                .map(spoken)).toEqual(['6,400 files · 12.8 GB']);
            expect(Array.from(page().querySelectorAll('[data-testid="confirm-change-list"] li')).map(spoken))
                .toEqual(['logs/2026-01/', 'and 7 more']);
            expect(page().querySelector('[data-testid="confirm-change-list"] [data-testid="assistant-place"]').getAttribute('data-path'))
                .toBe('logs/2026-01/');
            expect(choices().map(choice => choice.label)).toEqual(['Delete', 'Don\'t delete']);
            expect(page().querySelector('[data-testid="confirm-change-offer-versioning"]')).not.toBeNull();
        });

        it('shows what is lost strongly, the reason muted, and what Allow covers under the buttons', async () => {
            await show(DELETE_CARD);
            expect(all('confirm-change-line').map(line => line.dataset['weight'])).toEqual(['STRONG', 'MUTED']);
            expect(text('confirm-change-footnote'))
                .toBe('Covers the other deletes in app-logs for this request. Your next message asks again.');
            const answers = page().querySelector('.confirm-change-answers');
            expect(answers.compareDocumentPosition(page().querySelector('[data-testid="confirm-change-footnote"]')))
                .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        });

        it('says what was allowed once answered', async () => {
            await show(DELETE_CARD, 'complete', JSON.stringify({ confirmationId: 'c3', choice: 'ALLOW' }));
            expect(text('confirm-change-outcome')).toBe('Allowed: delete 8 folders from app-logs.');
            expect(page().querySelector('[data-testid="confirm-change-offer-versioning"]')).toBeNull();
        });

        it('shows the bucket in the answered line as a name, not a link inside the button', async () => {
            await show(DELETE_CARD, 'complete', JSON.stringify({ confirmationId: 'c3', choice: 'ALLOW' }));
            const summary = page().querySelector('[data-testid="confirm-change-summary"]');
            expect(Array.from(summary.querySelectorAll('[data-testid="card-value"]')).map(spoken)).toEqual(['app-logs']);
            expect(summary.querySelector('a, [data-testid="assistant-place"]')).toBeNull();
        });

        it('shows the plain answered line from an older server', async () => {
            const older = { ...DELETE_CARD, choices: DELETE_CARD.choices.map(({ answeredParts: _, ...choice }) => choice) };
            await show(older, 'complete', JSON.stringify({ confirmationId: 'c3', choice: 'ALLOW' }));
            expect(text('confirm-change-outcome')).toBe('Allowed: delete 8 folders from app-logs.');
            expect(page().querySelector('[data-testid="confirm-change-summary"] [data-testid="card-value"]')).toBeNull();
        });
    });

    describe('what this build does not know', () => {
        it('reads an unknown tone as a warning, and an unknown style as plain', async () => {
            await show({
                ...READ_CARD, tone: 'CATASTROPHIC',
                choices: [{ id: 'ALLOW', label: 'Go', style: 'GLOWING', answered: 'Gone.' }, READ_CARD.choices[1]],
            });
            expect(card().dataset['tone']).toBe('WARN');
            expect(card().querySelector('.confirm-change-tone').classList).toContain('pi-exclamation-triangle');
            expect(text('confirm-change-title')).toBe('Warning: Let the assistant read photos?');
            expect(choices()[0]).toEqual({ id: 'ALLOW', label: 'Go', style: 'PLAIN', danger: false });
        });

        it('reads a card from an older server, with no weights, footnote or storage class', async () => {
            await show(READ_CARD);
            expect(all('confirm-change-line').map(line => line.dataset['weight'] ?? null)).toEqual([null, null]);
            expect(page().querySelector('[data-testid="confirm-change-footnote"]')).toBeNull();
            expect(choices().length).toBe(2);
        });

        it('reads an unknown weight as normal, and a footnote or storage class it cannot read as absent', async () => {
            await show({
                ...DELETE_CARD, lines: [[{ text: 'Deleted files cannot be brought back.', weight: 'SHOUTING' }]],
                footnote: 'not a list of parts', storageClass: { from: 3 },
            });
            expect(all('confirm-change-line').map(line => line.dataset['weight'] ?? null)).toEqual([null]);
            expect(page().querySelector('[data-testid="confirm-change-footnote"]')).toBeNull();
            expect(choices().map(choice => choice.label)).toEqual(['Delete', 'Don\'t delete']);
        });

        it('reads a storage class change, with the class the files are in when the server knows it', () => {
            expect(CONFIRM_CHANGE_ARGS.parse({ ...DELETE_CARD, storageClass: { from: 'STANDARD', to: 'GLACIER' } }).storageClass)
                .toEqual({ from: 'STANDARD', to: 'GLACIER' });
            expect(CONFIRM_CHANGE_ARGS.parse({ ...DELETE_CARD, storageClass: { to: 'GLACIER' } }).storageClass)
                .toEqual({ to: 'GLACIER' });
            expect(CONFIRM_CHANGE_ARGS.parse(READ_CARD).storageClass).toBeUndefined();
        });

        it('leaves out an offer it does not know', async () => {
            await show({ ...READ_CARD, offers: [{ type: 'BUY_MORE_STORAGE', connectionId: 'c-1', bucket: 'photos' }] });
            expect(page().querySelectorAll('[data-testid="confirm-change-answers"] p-button').length).toBe(2);
            expect(choices().length).toBe(2);
        });

        it('shows a new kind of question as it comes', async () => {
            await show({
                ...READ_CARD, kind: 'RENAME_BUCKET', choices: [
                    { id: 'KEEP', label: 'Keep both', style: 'PRIMARY', answered: 'Kept both.' },
                    { id: 'REPLACE', label: 'Replace', style: 'DANGER', answered: 'Replaced.' },
                    { id: 'DENY', label: 'Cancel', style: 'PLAIN', answered: 'Cancelled.' },
                ],
            });
            expect(card().dataset['kind']).toBe('RENAME_BUCKET');
            expect(choices().map(choice => choice.label)).toEqual(['Keep both', 'Replace', 'Cancel']);
            await choose('KEEP');
            expect(answers).toEqual([{ confirmationId: 'c1', choice: 'KEEP' }]);
        });

        it('offers only to refuse a card it cannot read, never waiting on it', async () => {
            await show({ confirmationId: 'c9', toolCallId: 't9', title: 'not a list of parts', choices: [] });
            expect(text('confirm-change-unreadable')).toBe(UNREADABLE_CARD);
            expect(page().textContent).not.toContain('Preparing');
            expect(choices().map(choice => [choice.id, choice.label])).toEqual([['DENY', 'Don\'t allow']]);
            await choose('DENY');
            expect(answers).toEqual([{ confirmationId: 'c9', choice: 'DENY' }]);
        });

        it('keeps a past card it cannot read, with its answer', async () => {
            await show({ confirmationId: 'c9' }, 'complete', JSON.stringify({ confirmationId: 'c9', choice: 'DENY' }));
            expect(text('confirm-change-unreadable')).toBe(UNREADABLE_CARD);
            expect(text('confirm-change-outcome')).toBe('Not allowed.');
            expect(all('confirm-change-choice')).toEqual([]);
        });

        it('says it is preparing while the arguments still stream', async () => {
            await show({ confirmationId: 'c1' }, 'in-progress');
            expect(spoken(card())).toBe('Preparing a question…');
            expect(all('confirm-change-choice')).toEqual([]);
            expect(card().getAttribute('aria-label')).toBe('A question');
        });
    });

    it('shows a value as text, never as markup', async () => {
        const planted = '<img src=x onerror="alert(1)"><b>bold</b>';
        await show({
            ...READ_CARD,
            title: [{ text: 'Let the assistant read ' }, { value: planted, place: { connectionId: 'c-1', bucket: 'b', path: '' } }, { text: '?' }],
            lines: [[{ value: planted }], [{ text: '<i>server text is text too</i>' }]],
            list: { items: [{ value: planted }], more: 0 },
        });
        expect(page().querySelector('img, b, i:not(.pi)')).toBeNull();
        expect(text('confirm-change-title')).toBe(`Note: Let the assistant read ${planted}?`);
        expect(all('confirm-change-line').map(spoken)).toEqual([planted, '<i>server text is text too</i>']);
        expect(page().querySelector<HTMLElement>('[data-testid="confirm-change-list"] [data-testid="card-value"]').title).toBe(planted);
    });

    it('shows a name\'s direction characters as \uFFFD, so it cannot hide its extension', async () => {
        await show({ ...DELETE_CARD, list: { items: [{ value: 'invoice\u202Efdp.exe', place: { connectionId: 'c-1', bucket: 'b', path: 'invoice\u202Efdp.exe' } }], more: 0 } });
        expect(text('confirm-change-list')).toBe('invoice\uFFFDfdp.exe');
        expect(page().querySelector('[data-testid="confirm-change-list"] [data-testid="assistant-place"]').getAttribute('data-path'))
            .toBe('invoice\u202Efdp.exe');
    });

    it('lists the first 5 files, counts the rest, and shows all the server sent when asked', async () => {
        const items = Array.from({ length: 20 }, (_, i) => ({ value: `f${i}.txt` }));
        await show({ ...DELETE_CARD, list: { items, more: 5 } });
        const rows = () => Array.from(page().querySelectorAll('[data-testid="confirm-change-list"] li')).map(spoken);
        expect(rows().length).toBe(6);
        expect(text('confirm-change-more')).toBe('and 20 more · show all');
        page().querySelector<HTMLButtonElement>('[data-testid="confirm-change-show-all"]').click();
        fixture.detectChanges();
        expect(rows().length).toBe(21);
        expect(text('confirm-change-more')).toBe('and 5 more');
    });

    it('cuts a long name in the middle, so its extension shows, with the whole of it on hover', async () => {
        const name = 'reports/2026/quarterly-review-of-every-storage-bucket-we-own-final-v2.xlsx';
        await show({ ...DELETE_CARD, list: { items: [{ value: name }], more: 0 } });
        const shown = text('confirm-change-list');
        expect(Array.from(shown).length).toBe(36);
        expect(shown.startsWith('reports/2026/')).toBe(true);
        expect(shown.endsWith('-v2.xlsx')).toBe(true);
        expect(shown).toContain('…');
        expect(page().querySelector<HTMLElement>('[data-testid="confirm-change-list"] [data-testid="card-value"]').title).toBe(name);
    });

    it('shows a short name whole, and a title\'s long name whole too', async () => {
        const long = 'a-bucket-with-a-very-long-name-that-goes-on-and-on-and-on';
        await show({ ...DELETE_CARD, title: [{ text: 'Delete from ' }, { value: long }, { text: '?' }],
            list: { items: [{ value: 'logs/a.txt' }], more: 0 } });
        expect(text('confirm-change-list')).toBe('logs/a.txt');
        expect(text('confirm-change-title')).toBe(`Danger: Delete from ${long}?`);
    });

    describe('a storage class card', () => {
        const GENERAL = 'In some storage classes a file must be restored before it opens, which can take hours. Your provider may '
            + 'also charge to read files, or to change or delete them early.';

        it('says what the class means on a provider whose docs were checked, in place of the general line', async () => {
            notedProvider = 'aws';
            await show(STORAGE_CLASS_CARD);
            expect(all('confirm-change-line').map(spoken)).toEqual([
                'This can change how fast this file opens and what your storage provider charges.',
                'On AWS, a file in GLACIER must be restored before it opens. AWS charges to restore it, and for a minimum time stored.',
            ]);
            expect(all('confirm-change-line').map(line => line.dataset['weight'])).toEqual(['STRONG', 'MUTED']);
        });

        it('keeps the general line for a provider or class nobody checked', async () => {
            notedProvider = null;
            await show(STORAGE_CLASS_CARD);
            expect(spoken(all('confirm-change-line')[1])).toBe(GENERAL);
            notedProvider = 'r2';
            await show(STORAGE_CLASS_CARD);
            expect(spoken(all('confirm-change-line')[1])).toBe(GENERAL);
        });

        it('keeps the general line when the server sent no single new class', async () => {
            notedProvider = 'aws';
            await show({ ...STORAGE_CLASS_CARD, storageClass: undefined });
            expect(spoken(all('confirm-change-line')[1])).toBe(GENERAL);
        });
    });

    describe('its layout', () => {
        const order = () => Array.from(card().querySelectorAll<HTMLElement>('[data-testid]'))
            .map(element => element.dataset['testid'])
            .filter(id => ['confirm-change-title', 'confirm-change-line', 'confirm-change-facts', 'confirm-change-list',
                'confirm-change-answers', 'confirm-change-footnote'].includes(id))
            .filter((id, index, ids) => ids[index - 1] !== id);

        it('reads title, lines, facts, list, buttons, then the footnote', async () => {
            await show(DELETE_CARD);
            expect(order()).toEqual(['confirm-change-title', 'confirm-change-line', 'confirm-change-facts', 'confirm-change-list',
                'confirm-change-answers', 'confirm-change-footnote']);
        });

        it('puts the action first, the offer in the middle and the refusal last, as text', async () => {
            await show(DELETE_CARD);
            const row = page().querySelector('[data-testid="confirm-change-answers"]');
            const buttons = Array.from(row.querySelectorAll<HTMLElement>(':scope > * , :scope > ng-component'))
                .map(element => element.dataset['choice'] ?? element.dataset['testid']).filter(Boolean);
            expect(buttons).toEqual(['ALLOW', 'confirm-change-offer-versioning', 'DENY']);
            expect(row.querySelector('[data-choice="ALLOW"] .p-button-danger')).not.toBeNull();
            expect(row.querySelector('[data-testid="confirm-change-offer-versioning"] .p-button-outlined')).not.toBeNull();
            expect(row.querySelector('[data-choice="DENY"] .p-button-text')).not.toBeNull();
            expect(row.querySelector('[data-choice="DENY"] .p-button-danger')).toBeNull();
            expect(row.querySelector('[data-testid="confirm-change-offer-versioning"] .p-button-danger')).toBeNull();
        });

        it('draws a warning\'s triangle outlined, and no danger colour on a card that is not danger', async () => {
            await show({ ...DELETE_CARD, tone: 'WARN', choices: [{ ...DELETE_CARD.choices[0], style: 'PRIMARY' }, DELETE_CARD.choices[1]] });
            const icon = card().querySelector<HTMLElement>('[data-testid="confirm-change-tone"]');
            expect(icon.dataset['icon']).toBe('warn');
            expect(icon.classList).toContain('pi-exclamation-triangle');
            expect(card().querySelector('.p-button-danger')).toBeNull();
        });

        it('replaces the buttons with the versioning step, and Back brings them back', async () => {
            await show(DELETE_CARD);
            await click('[data-testid="confirm-change-offer-versioning"]');
            expect(page().querySelector('[data-testid="confirm-change-answers"]')).toBeNull();
            expect(all('confirm-change-choice')).toEqual([]);
            expect(text('confirm-change-turn-on-step')).toContain('Turn on versioning in app-logs');
            await click('[data-testid="confirm-change-back"]');
            expect(page().querySelector('[data-testid="confirm-change-turn-on-step"]')).toBeNull();
            expect(choices().map(choice => choice.label)).toEqual(['Delete', 'Don\'t delete']);
            await choose('DENY');
            expect(answers).toEqual([{ confirmationId: 'c3', choice: 'DENY' }]);
        });

        it('focuses the card, never a button, also with an offer', async () => {
            await show(DELETE_CARD);
            await new Promise(resolve => setTimeout(resolve));
            expect(document.activeElement).toBe(card());
        });
    });

    describe('its offers', () => {
        const versioningPost = () => http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/s3/connections/c-1/versioning'));
        const ASK_OWNER = { ...DELETE_CARD, offers: [{ type: 'ASK_OWNER', connectionId: 'c-1', bucket: 'app-logs', owner: 'Ana <ana@x>' }] };

        it('turns versioning on, then answers Allow', async () => {
            await show(DELETE_CARD);
            expect(text('confirm-change-offer-versioning')).toBe('Turn on versioning first…');
            await click('[data-testid="confirm-change-offer-versioning"]');
            expect(text('confirm-change-turn-on-step')).toContain('Turn on versioning in app-logs');
            expect(text('confirm-change-turn-on-step')).toContain(
                'From now on, a file that is changed or deleted keeps its old versions, so it can be brought back.');
            expect(text('confirm-change-turn-on-step')).toContain(VERSIONING_WARNING);
            expect(text('confirm-change-turn-on')).toBe('Turn on, then delete');
            await click('[data-testid="confirm-change-turn-on"]');
            const request = versioningPost();
            expect(request.request.params.get('bucket')).toBe('app-logs');
            expect(request.request.body).toEqual({ enabled: true, expireOldVersionsAfterDays: 30 });
            request.flush({ status: 'ON', oldVersionExpiry: 'EXPIRES' });
            await fixture.whenStable();
            expect(answers).toEqual([{ confirmationId: 'c3', choice: 'ALLOW' }]);
            fixture.componentRef.setInput('toolCall', {
                id: 'call-1', name: 'confirm_change', status: 'complete', args: DELETE_CARD, choice: 'ALLOW',
            } satisfies ChatToolCall);
            fixture.detectChanges();
            expect(text('confirm-change-outcome')).toBe(
                'Versioning is on in app-logs. Allowed: delete 8 folders. They can be brought back for 30 days.');
        });

        it('keeps the choice\'s Allow line after a turn-on when an older server sends the offer none', async () => {
            const older = { ...DELETE_CARD, offers: [{ type: 'TURN_ON_VERSIONING', connectionId: 'c-1', bucket: 'app-logs' }] };
            await show(older);
            await click('[data-testid="confirm-change-offer-versioning"]');
            await click('[data-testid="confirm-change-turn-on"]');
            versioningPost().flush({ status: 'ON', oldVersionExpiry: 'EXPIRES' });
            await fixture.whenStable();
            fixture.componentRef.setInput('toolCall', {
                id: 'call-1', name: 'confirm_change', status: 'complete', args: older, choice: 'ALLOW',
            } satisfies ChatToolCall);
            fixture.detectChanges();
            expect(text('confirm-change-outcome')).toBe(
                'Versioning is on in app-logs. Allowed: delete 8 folders from app-logs. They can be brought back for 30 days.');
        });

        it('says when old versions will be kept until deleted', async () => {
            await show(DELETE_CARD);
            await click('[data-testid="confirm-change-offer-versioning"]');
            await click('[data-testid="confirm-change-turn-on"]');
            versioningPost().flush({ status: 'ON', oldVersionExpiry: 'KEPT_UNTIL_DELETED' });
            await fixture.whenStable();
            fixture.componentRef.setInput('toolCall', {
                id: 'call-1', name: 'confirm_change', status: 'complete', args: DELETE_CARD, choice: 'ALLOW',
            } satisfies ChatToolCall);
            fixture.detectChanges();
            expect(text('confirm-change-outcome')).toBe('Versioning is on in app-logs. Allowed: delete 8 folders. '
                + 'They can be brought back: this storage keeps old versions until they are deleted.');
        });

        it('stops offering it when the storage has no versioning, and answers nothing', async () => {
            await show(DELETE_CARD);
            await click('[data-testid="confirm-change-offer-versioning"]');
            await click('[data-testid="confirm-change-turn-on"]');
            versioningPost().flush({ httpStatus: 422, message: 'x', errorCode: 'VersioningNotSupported' }, { status: 422, statusText: 'x' });
            await fixture.whenStable();
            fixture.detectChanges();
            expect(text('confirm-change-problem')).toBe('This storage has no versioning, so it cannot be turned on.');
            expect(page().querySelector('[data-testid="confirm-change-offer-versioning"]')).toBeNull();
            expect(answers).toEqual([]);
            expect(choices().length).toBe(2);
        });

        it('gives the words to pass on when the storage refuses', async () => {
            await show(DELETE_CARD);
            await click('[data-testid="confirm-change-offer-versioning"]');
            await click('[data-testid="confirm-change-turn-on"]');
            versioningPost().flush({ httpStatus: 403, message: 'x' }, { status: 403, statusText: 'x' });
            await fixture.whenStable();
            fixture.detectChanges();
            expect(text('confirm-change-request')).toContain('Please turn on versioning for the bucket "app-logs"');
            expect(answers).toEqual([]);
        });

        it('offers no turn-on where the provider has no versioning, or the card no Allow', async () => {
            lacksVersioning = true;
            await show(DELETE_CARD);
            expect(page().querySelector('[data-testid="confirm-change-offer-versioning"]')).toBeNull();
            lacksVersioning = false;
            await show({ ...DELETE_CARD, choices: [{ id: 'DENY', label: 'Cancel', style: 'PLAIN', answered: 'Cancelled.' }] });
            expect(page().querySelector('[data-testid="confirm-change-offer-versioning"]')).toBeNull();
        });

        it('asks the owner, which answers nothing, the owner\'s name a value', async () => {
            await show(ASK_OWNER);
            expect(text('confirm-change-ask-owner')).toBe('Ask Ana <ana@x> to turn on versioning');
            expect(page().querySelector('[data-testid="confirm-change-ask-owner"] bdi').textContent).toBe('Ana <ana@x>');
            await click('[data-testid="confirm-change-ask-owner"]');
            const request = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/assistant/versioning-requests'));
            expect(request.request.body).toEqual({ connectionId: 'c-1', bucket: 'app-logs' });
            request.flush({ sentAt: '2026-12-19T00:00:00Z' });
            await fixture.whenStable();
            fixture.detectChanges();
            expect(text('confirm-change-asked')).toBe(
                'Asked Ana <ana@x> to turn on versioning. This card does not wait for the answer: choose Delete or Don\'t delete.');
            expect(answers).toEqual([]);
            expect(choices().length).toBe(2);
        });

        it('says why the owner could not be asked', async () => {
            await show(ASK_OWNER);
            await click('[data-testid="confirm-change-ask-owner"]');
            http.expectOne(r => r.url.endsWith('/api/assistant/versioning-requests'))
                .flush({ httpStatus: 429, message: 'x', errorCode: 'TooManyVersioningRequests' }, { status: 429, statusText: 'x' });
            await fixture.whenStable();
            fixture.detectChanges();
            expect(text('confirm-change-problem')).toBe('The owner has been asked too often today. Try again tomorrow.');
        });
    });
});
