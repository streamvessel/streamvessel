import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ButtonModule } from 'primeng/button';
import { MessageService } from 'primeng/api';
import { AssistantApiService } from '../api/assistant-api.service';
import { AssistantContextService } from '../assistant-context.service';
import { AssistantPanelState } from '../assistant-panel-state.service';
import { formatBytes } from '../../../storage-manager/common/format-bytes';
import { ConfirmChangeArgs } from './confirm-change';
import { CardDecision } from '../chat/chat-rows';
import { ConfirmChangeCardComponent } from './confirm-change-card.component';
import { ConfirmChangeConsentComponent } from './confirm-change-consent.component';
import { OldVersionDaysModule } from '../../versioning-requests/old-version-days.component';
import { AssistantPlaces } from '../places/assistant-places.service';
import { Place } from '../places/place';
import { PlaceLinksComponent } from '../places/place-links.component';

const MAIN = { connectionId: 'c-1', connectionName: 'Main', bucket: 'photos' };
const ARCHIVE = { connectionId: 'c-2', connectionName: 'Archive', bucket: 'old' };

function args(overrides: Partial<ConfirmChangeArgs> = {}): ConfirmChangeArgs {
    return {
        confirmationId: 'conf-1', action: 'DELETE', connection: MAIN, keys: ['a.jpg', 'b.jpg'], objects: 5, bytes: 2048,
        versioning: 'ON', overwrites: false, canStoreConsent: true, canTurnOnVersioning: false, canAskOwner: false, ...overrides,
    };
}

describe('ConfirmChangeCardComponent', () => {
    let fixture: ComponentFixture<ConfirmChangeCardComponent>;
    let http: HttpTestingController;
    let answers: unknown[];
    /** What the user's connection list says about ownership; null while unknown. */
    let owned: boolean | null;
    /** The places the card's links asked to open. */
    let opened: (Place & { inNewPane: boolean })[];
    /** The connection's provider documents no versioning (the endpoint kit's fact). */
    let lacksVersioning: boolean;

    beforeEach(() => {
        TestBed.configureTestingModule({
            declarations: [ConfirmChangeCardComponent, ConfirmChangeConsentComponent, PlaceLinksComponent],
            imports: [CommonModule, FormsModule, ButtonModule, OldVersionDaysModule],
            providers: [provideHttpClient(), provideHttpClientTesting(), AssistantApiService, AssistantPanelState, MessageService,
                { provide: AssistantContextService, useValue: { owns: () => owned, lacksVersioning: () => lacksVersioning } },
                { provide: AssistantPlaces, useValue: { open: (place: Place, inNewPane: boolean) => opened.push({ ...place, inNewPane }) } }],
        });
        http = TestBed.inject(HttpTestingController);
        answers = [];
        owned = null;
        opened = [];
        lacksVersioning = false;
    });

    afterEach(() => http.verify());

    async function show(call: Partial<ConfirmChangeArgs> | null, status: 'in-progress' | 'executing' | 'complete' = 'executing',
                        result?: string): Promise<void> {
        fixture = TestBed.createComponent(ConfirmChangeCardComponent);
        fixture.componentRef.setInput('toolCall', {
            id: 'call-1', name: 'confirm_change', status, args: call ?? {}, result,
            // As `chatRows` reads it off the result.
            decision: result ? (JSON.parse(result) as { decision?: CardDecision }).decision : undefined,
        });
        fixture.componentInstance.respond.subscribe(answer => answers.push(answer));
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    }

    const page = () => fixture.nativeElement as HTMLElement;
    // As read: without the word joiner that holds a file's eye to its link.
    const text = (testId: string) => page().querySelector(`[data-testid="${testId}"]`)?.textContent
        ?.replace(/\u2060/g, '').replace(/\s+/g, ' ').trim() ?? null;
    async function click(testId: string): Promise<void> {
        (page().querySelector(`[data-testid="${testId}"] button`) as HTMLButtonElement).click();
        await fixture.whenStable();
        fixture.detectChanges();
    }
    const expectPost = (url: string) => http.expectOne(request => request.method === 'POST' && request.url.endsWith(url));

    it('says what will change, where, how much, and whether it can be undone', async () => {
        await show(args());
        expect(page().textContent).toContain('Delete 5 files?');
        expect(text('confirm-change-where')).toBe('In Main › photos');
        expect(text('confirm-change-keys')).toContain('a.jpg');
        expect(text('confirm-change-keys')).toContain('and 3 more');
        expect(page().textContent).toContain(`5 files · ${formatBytes(2048)} in all`);
        // Versioning is no undo the app offers: the card says where the earlier versions are.
        expect(text('confirm-change-versioning')).toContain('restore them from your storage provider\'s console');
        expect(page().querySelector('[data-testid="confirm-change-versioning"]').getAttribute('data-tone')).toBe('neutral');
    });

    it('names a folder with its count and size', async () => {
        await show(args({ keys: [], prefix: 'old-logs/', objects: 12, bytes: 576_000 }));
        expect(text('confirm-change-folder')).toBe(`The folder old-logs (12 files · ${formatBytes(576_000)})`);
        expect(page().querySelector('.confirm-change-size')).toBeNull();
    });

    it('says what will change when the server cannot count it', async () => {
        await show(args({ objects: null, keys: [], prefix: 'logs/' }));
        expect(page().textContent).toContain('Delete the files?');
        expect(text('confirm-change-folder')).toBe(`The folder logs (${formatBytes(2048)})`);
    });

    it('says when a move replaces files of the same name where it writes', async () => {
        await show(args({ action: 'MOVE', destination: ARCHIVE, overwrites: true }));
        expect(text('confirm-change-overwrites')).toBe('Files with the same names in old will be replaced.');
        await show(args({ action: 'MOVE', destination: ARCHIVE, destinationPrefix: 'notes/', overwrites: true }));
        expect(text('confirm-change-overwrites')).toBe('Files with the same names in notes/ will be replaced.');
        await show(args({ action: 'MOVE', destination: ARCHIVE }));
        expect(page().querySelector('[data-testid="confirm-change-overwrites"]')).toBeNull();
    });

    it('names both buckets of a move', async () => {
        await show(args({ action: 'MOVE', destination: ARCHIVE, keys: [], prefix: 'trips/' }));
        expect(text('confirm-change-where')).toBe('From Main › photos to Archive › old');
        expect(text('confirm-change-folder')).toContain('The folder trips');
    });

    it('names a move within one bucket once, and the folder it goes into when the server names it', async () => {
        await show(args({ action: 'MOVE', destination: MAIN, destinationPrefix: 'notes/', keys: [], prefix: 'reports/2025/' }));
        expect(text('confirm-change-where')).toBe('In Main › photos, into notes/');
        await show(args({ action: 'MOVE', destination: MAIN }));
        expect(text('confirm-change-where')).toBe('In Main › photos');
    });

    it('names where a single file goes, and a folder at the top of the bucket', async () => {
        await show(args({ action: 'MOVE', destination: ARCHIVE, keys: ['a.txt'], objects: 1, destinationKey: 'notes/a.txt' }));
        expect(text('confirm-change-where')).toBe('From Main › photos to Archive › old, as notes/a.txt');
        await show(args({ action: 'MOVE', destination: MAIN, keys: [], prefix: 'r/', destinationPrefix: '' }));
        expect(text('confirm-change-where')).toBe('In Main › photos, into the bucket\'s top folder');
    });

    // The server counts what the destination holds, not what is replaced.
    it('says what the destination already holds when the change overwrites', async () => {
        await show(args({ action: 'MOVE', destination: ARCHIVE, keys: [], prefix: 'r/', destinationPrefix: 'notes/', overwrites: true, objectsAtDestination: 3 }));
        expect(text('confirm-change-overwrites')).toBe('notes/ already holds 3 files; files with the same names will be replaced.');
        await show(args({ action: 'MOVE', destination: ARCHIVE, keys: ['a.txt'], destinationKey: 'notes/a.txt', overwrites: true, objectsAtDestination: 1 }));
        expect(text('confirm-change-overwrites')).toBe('notes/a.txt already exists and will be replaced.');
    });

    it('links every place it names, and opens each where it is', async () => {
        await show(args({ action: 'MOVE', destination: ARCHIVE, destinationPrefix: 'notes/' }));
        const where = Array.from(page().querySelectorAll<HTMLButtonElement>('[data-testid="confirm-change-where"] [data-testid="assistant-place"]'));
        expect(where.map(link => link.textContent)).toEqual(['photos', 'old', 'notes/']);
        where[2].click();
        const keys = Array.from(page().querySelectorAll<HTMLButtonElement>('[data-testid="confirm-change-keys"] [data-testid="assistant-place"]'));
        expect(keys.map(link => link.textContent)).toEqual(['a.jpg', 'b.jpg']);
        keys[0].dispatchEvent(new MouseEvent('click', { shiftKey: true }));
        expect(opened).toEqual([
            // A destination prefix is where to look, shown as its folder.
            { connectionId: 'c-2', bucket: 'old', path: 'notes/', prefix: true, inNewPane: false },
            { connectionId: 'c-1', bucket: 'photos', path: 'a.jpg', inNewPane: true },
        ]);
    });

    it('says when a change it allowed was then refused, and leads nowhere', async () => {
        fixture = TestBed.createComponent(ConfirmChangeCardComponent);
        fixture.componentRef.setInput('toolCall', {
            id: 'call-1', name: 'confirm_change', status: 'complete', args: args({ action: 'CREATE', destination: ARCHIVE, destinationPrefix: 'photos/' }),
            result: JSON.stringify({ confirmationId: 'conf-1', decision: 'ALLOW' }), decision: 'ALLOW',
            writeNotRun: { kind: 'REFUSED', why: 'photos/ in old already has files.' },
        });
        fixture.detectChanges();
        expect(text('confirm-change-outcome')).toBe('Allowed, but not done: photos/ in old already has files.');
        expect(page().querySelector('[data-testid="confirm-change-result"]')).toBeNull();
    });

    it('leads an allowed change to where its files are now', async () => {
        await show(args({ action: 'MOVE', destination: ARCHIVE, destinationPrefix: 'notes/' }), 'complete',
            JSON.stringify({ confirmationId: 'conf-1', decision: 'ALLOW' }));
        expect(text('confirm-change-outcome')).toBe('Allowed. Open notes/');
        (page().querySelector('[data-testid="confirm-change-result"] button') as HTMLButtonElement).click();
        expect(opened).toEqual([{ connectionId: 'c-2', bucket: 'old', path: 'notes/', prefix: true, inNewPane: false }]);
    });

    it('says whose bucket a shared one is', async () => {
        owned = false;
        await show(args({ owner: 'Olivia Owner' }));
        expect(text('confirm-change-where')).toBe('In Main › photos, shared with you by Olivia Owner');
        owned = true;
        await show(args({ owner: null }));
        expect(text('confirm-change-where')).toBe('In Main › photos');
    });

    // CREATE exists only for the cross-connection rule, which has no consent exception: consent
    // there would let a file in one connection have later runs copy into another unasked.
    it('asks before new files elsewhere every time, with nothing to undo', async () => {
        await show(args({ action: 'CREATE', versioning: 'NEVER_ON', objects: 2, keys: ['a.txt', 'b.txt'], canStoreConsent: false }));
        expect(page().textContent).toContain('Write 2 new files?');
        expect(text('confirm-change-versioning')).toContain('nothing that exists changes');
        // Neutral, not reassuring: new files somewhere else can still be the wrong thing to do.
        expect(page().querySelector('[data-testid="confirm-change-versioning"]').getAttribute('data-tone')).toBe('neutral');
        expect(page().querySelector('[data-testid="confirm-change-allow-always"]')).toBeNull();
        await click('confirm-change-allow');
        expect(answers).toEqual([{ confirmationId: 'conf-1', decision: 'ALLOW' }]);
    });

    it('titles a copy by where it goes, and says who sees it in a shared bucket', async () => {
        owned = false;
        await show(args({ action: 'CREATE', destination: ARCHIVE, objects: 8, canStoreConsent: false, owner: 'Olivia' }));
        expect(page().textContent).toContain('Copy 8 files to old?');
        expect(text('confirm-change-visible')).toBe('People with access to old will see these files.');
        owned = true;
        await show(args({ action: 'CREATE', destination: ARCHIVE, objects: 8, canStoreConsent: false }));
        expect(page().querySelector('[data-testid="confirm-change-visible"]')).toBeNull();
    });

    it('offers no "don\'t ask again", nor versioning, where the server does not offer consent', async () => {
        await show(args({ versioning: 'NEVER_ON', canTurnOnVersioning: true, canStoreConsent: false }));
        expect(page().querySelector('[data-testid="confirm-change-allow-always"]')).toBeNull();
        expect(page().querySelector('[data-testid="confirm-change-allow"]')).not.toBeNull();
        expect(page().querySelector('[data-testid="confirm-change-deny"]')).not.toBeNull();
    });

    it('sends the card\'s confirmation id with the consent, and allows once when the server refuses it', async () => {
        await show(args());
        await click('confirm-change-allow-always');
        const store = expectPost('/api/assistant/consents');
        expect(store.request.body).toEqual({ confirmationId: 'conf-1', connectionId: 'c-1', bucket: 'photos' });
        store.flush({ httpStatus: 409, message: 'x', errorCode: 'ConsentNotOffered' }, { status: 409, statusText: 'Conflict' });
        http.expectOne(r => r.method === 'GET' && r.url.endsWith('/api/assistant/consents')).flush([]);
        expect(answers).toEqual([{ confirmationId: 'conf-1', decision: 'ALLOW' }]);
    });

    it('turns versioning on in the bucket a copy replaces files in, and stores consent there', async () => {
        await show(args({ action: 'OVERWRITE', destination: ARCHIVE, versioning: 'NEVER_ON', canTurnOnVersioning: true }));
        await click('confirm-change-allow-always');
        expect(page().textContent).toContain('Turn on versioning in old');
        // The step says it in its own words: no second line that the change cannot be undone.
        expect(page().querySelector('[data-testid="confirm-change-versioning"]')).toBeNull();
        await click('confirm-change-turn-on');
        expectPost('/api/s3/connections/c-2/versioning').flush({ status: 'ON', oldVersionExpiry: 'EXPIRES' });
        const consent = expectPost('/api/assistant/consents');
        expect(consent.request.body).toEqual({ confirmationId: 'conf-1', connectionId: 'c-2', bucket: 'old' });
        consent.flush({ id: 'k-1', connectionId: 'c-2', bucket: 'old', createdAt: '' });
        expect(answers).toEqual([{ confirmationId: 'conf-1', decision: 'ALLOW' }]);

        // Answered, the card no longer says versioning is off.
        fixture.componentRef.setInput('toolCall', { ...fixture.componentInstance.toolCall(), status: 'complete',
            result: JSON.stringify({ confirmationId: 'conf-1', decision: 'ALLOW' }) });
        fixture.detectChanges();
        expect(text('confirm-change-versioning')).toContain('Versioning is on');
    });

    it('offers no versioning on a change across two buckets, only consent under the warning', async () => {
        await show(args({ action: 'MOVE', destination: ARCHIVE, versioning: 'NEVER_ON', canTurnOnVersioning: true, canAskOwner: true, owner: 'Dana' }));
        await click('confirm-change-allow-always');
        expect(page().querySelector('[data-testid="confirm-change-consent"]').getAttribute('data-path')).toBe('two-buckets');
        expect(page().querySelector('[data-testid="confirm-change-turn-on"]')).toBeNull();
        expect(page().querySelector('[data-testid="confirm-change-ask-owner"]')).toBeNull();
        expect(text('confirm-change-warning')).toContain('Changes in photos and old cannot be undone');
        expect(text('confirm-change-consent-anyway')).toBe('Move these 5 files, and don\'t ask again in photos and old');
    });

    it('tells a share apart by the user\'s own connections, not by the owner\'s name', async () => {
        owned = false;
        await show(args({ versioning: 'NEVER_ON', owner: null, canAskOwner: false }));
        await click('confirm-change-allow-always');
        expect(page().querySelector('[data-testid="confirm-change-consent"]').getAttribute('data-path')).toBe('shared');
        expect(page().querySelector('[data-testid="confirm-change-consent-anyway"]')).not.toBeNull();
    });

    it('re-reads the stored consents when one of two is refused', async () => {
        await show(args({ action: 'MOVE', destination: ARCHIVE }));
        await click('confirm-change-allow-always');
        expectPost('/api/assistant/consents').flush({ id: 'k-1', connectionId: 'c-1', bucket: 'photos', createdAt: '' });
        expectPost('/api/assistant/consents').flush({}, { status: 500, statusText: 'Error' });
        http.expectOne(r => r.method === 'GET' && r.url.endsWith('/api/assistant/consents')).flush([]);
    });

    it('offers nothing until the arguments have arrived', async () => {
        await show({ confirmationId: 'conf-1' });
        expect(page().textContent).toContain('Preparing a change');
        expect(page().querySelector('[data-testid="confirm-change-allow"]')).toBeNull();
    });

    it('answers allow once and don\'t do it with the decision alone', async () => {
        await show(args());
        await click('confirm-change-allow');
        await show(args());
        await click('confirm-change-deny');
        expect(answers).toEqual([
            { confirmationId: 'conf-1', decision: 'ALLOW' },
            { confirmationId: 'conf-1', decision: 'DENY' },
        ]);
    });

    it('stores consent first, then allows, where versioning is on', async () => {
        await show(args());
        await click('confirm-change-allow-always');
        expect(answers).toEqual([]);
        expectPost('/api/assistant/consents').flush({ id: 'k-1', ...MAIN, createdAt: '' });
        expect(answers).toEqual([{ confirmationId: 'conf-1', decision: 'ALLOW' }]);
    });

    it('stores consent for both buckets of a move', async () => {
        await show(args({ action: 'MOVE', destination: ARCHIVE }));
        expect(text('confirm-change-allow-always')).toBe('Allow, and stop asking for changes in photos and old (up to 1,000 files at a time)');
        await click('confirm-change-allow-always');
        const first = expectPost('/api/assistant/consents');
        expect(first.request.body).toEqual({ confirmationId: 'conf-1', connectionId: 'c-1', bucket: 'photos' });
        first.flush({ id: 'k-1', connectionId: 'c-1', bucket: 'photos', createdAt: '' });
        const second = expectPost('/api/assistant/consents');
        expect(second.request.body).toEqual({ confirmationId: 'conf-1', connectionId: 'c-2', bucket: 'old' });
        second.flush({ id: 'k-2', connectionId: 'c-2', bucket: 'old', createdAt: '' });
        expect(answers.length).toBe(1);
    });

    it('offers to turn on versioning to its owner, with old versions expiring after 30 days', async () => {
        await show(args({ versioning: 'NEVER_ON', canTurnOnVersioning: true }));
        expect(text('confirm-change-versioning')).toContain('cannot be undone');
        await click('confirm-change-allow-always');
        expect(page().querySelector('[data-testid="confirm-change-consent"]').getAttribute('data-path')).toBe('turn-on');
        expect(page().textContent).toContain('suspended but never fully turned off');
        expect(page().textContent).toContain('may cost money');
        expect(text('confirm-change-turn-on')).toBe('Turn on versioning, then delete');
        await click('confirm-change-turn-on');
        const versioning = expectPost('/api/s3/connections/c-1/versioning');
        expect(versioning.request.params.get('bucket')).toBe('photos');
        expect(versioning.request.body).toEqual({ enabled: true, expireOldVersionsAfterDays: 30 });
        versioning.flush({ status: 'ON', oldVersionExpiry: 'EXPIRES', expireOldVersionsAfterDays: 30 });
        expectPost('/api/assistant/consents').flush({ id: 'k-1', ...MAIN, createdAt: '' });
        expect(answers).toEqual([{ confirmationId: 'conf-1', decision: 'ALLOW' }]);
    });

    it('says versioning could not be checked, and offers nothing to turn on, when the server could not read it', async () => {
        owned = true;
        await show(args({ versioning: 'UNKNOWN' }));
        expect(text('confirm-change-versioning')).toBe('Couldn\'t check this bucket\'s versioning: treat the change as permanent.');
        await click('confirm-change-allow-always');
        expect(page().querySelector('[data-testid="confirm-change-consent"]').getAttribute('data-path')).toBe('unknown');
        expect(text('confirm-change-warning')).toBe('Versioning in photos could not be checked: treat changes there as permanent.');
        expect(page().querySelector('[data-testid="confirm-change-turn-on"]')).toBeNull();
        expect(page().querySelector('[data-testid="confirm-change-request"]')).toBeNull();
    });

    it('shows a card whose versioning this build does not know, as unknown', async () => {
        await show({ ...args(), versioning: 'SOMETHING_NEW' } as unknown as ConfirmChangeArgs);
        expect(text('confirm-change-versioning')).toContain('Couldn\'t check');
    });

    it('says a provider without versioning has none, though the server read it as off', async () => {
        lacksVersioning = true;
        await show(args({ versioning: 'NEVER_ON', canTurnOnVersioning: true }));
        expect(text('confirm-change-versioning')).toBe('This storage has no versioning: the change cannot be undone.');
        await click('confirm-change-allow-always');
        expect(page().querySelector('[data-testid="confirm-change-consent"]').getAttribute('data-path')).toBe('unsupported');
    });

    it('names the owner in the warning on a shared bucket whose storage has no versioning', async () => {
        lacksVersioning = true;
        owned = false;
        await show(args({ versioning: 'UNKNOWN', owner: 'Dana' }));
        await click('confirm-change-allow-always');
        expect(page().querySelector('[data-testid="confirm-change-consent"]').getAttribute('data-path')).toBe('unsupported');
        expect(text('confirm-change-warning')).toBe('Deleted or replaced files are gone for Dana and everyone using photos.');
    });

    it('checks the provider of a move\'s source, the bucket whose versioning the server read', async () => {
        lacksVersioning = false;
        TestBed.inject(AssistantContextService).lacksVersioning = (id: string) => id === ARCHIVE.connectionId;
        await show(args({ action: 'MOVE', destination: ARCHIVE, versioning: 'NEVER_ON' }));
        expect(text('confirm-change-versioning')).toBe('Versioning is off: the change cannot be undone.');
    });

    it('believes the storage over the provider fact when it says versioning is on', async () => {
        lacksVersioning = true;
        await show(args({ versioning: 'ON' }));
        expect(text('confirm-change-versioning')).toContain('Versioning is on');
    });

    it('says the storage has no versioning when turning it on is answered so, and offers consent under the warning', async () => {
        await show(args({ versioning: 'NEVER_ON', canTurnOnVersioning: true }));
        await click('confirm-change-allow-always');
        await click('confirm-change-turn-on');
        expectPost('/api/s3/connections/c-1/versioning').flush(
            { message: 'no versioning', errorCode: 'VersioningNotSupported' }, { status: 422, statusText: 'Unprocessable Content' });
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(text('confirm-change-problem')).toBe('This storage has no versioning, so it cannot be turned on.');
        expect(page().querySelector('[data-testid="confirm-change-consent"]').getAttribute('data-path')).toBe('unsupported');
        expect(page().querySelector('[data-testid="confirm-change-turn-on"]')).toBeNull();
        expect(page().querySelector('[data-testid="confirm-change-consent-anyway"]')).not.toBeNull();
        expect(answers).toEqual([]);
    });

    it('keeps old versions for the days the user chose', async () => {
        await show(args({ versioning: 'SUSPENDED', canTurnOnVersioning: true }));
        await click('confirm-change-allow-always');
        expect(page().textContent).toContain('Keep old versions for 30 days');
        (page().querySelector('[data-testid="old-version-days-change"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        const days = page().querySelector('[data-testid="old-version-days-input"]') as HTMLInputElement;
        await fixture.whenStable();
        days.value = '90';
        days.dispatchEvent(new Event('input'));
        await fixture.whenStable();
        fixture.detectChanges();
        await click('confirm-change-turn-on');
        expect(expectPost('/api/s3/connections/c-1/versioning').request.body).toEqual({ enabled: true, expireOldVersionsAfterDays: 90 });
    });

    it('gives text to pass on when the storage refuses versioning, and allows nothing', async () => {
        await show(args({ versioning: 'NEVER_ON', canTurnOnVersioning: true }));
        await click('confirm-change-allow-always');
        await click('confirm-change-turn-on');
        expectPost('/api/s3/connections/c-1/versioning').flush({ message: 'denied' }, { status: 403, statusText: 'Forbidden' });
        fixture.detectChanges();
        expect(text('confirm-change-problem')).toContain('refused to turn on versioning');
        expect(text('confirm-change-request')).toContain('turn on versioning for the bucket "photos"');
        expect(answers).toEqual([]);
    });

    it('on a shared connection, warns, stores consent anyway, and asks the owner where offered', async () => {
        await show(args({ versioning: 'NEVER_ON', owner: 'Dana', canAskOwner: true }));
        await click('confirm-change-allow-always');
        expect(text('confirm-change-warning')).toBe('Deleted or replaced files are gone for Dana and everyone using photos.');
        expect(text('confirm-change-consent-anyway')).toBe('Delete these 5 files, and don\'t ask again in photos');
        await click('confirm-change-ask-owner');
        expectPost('/api/assistant/versioning-requests').flush({ sentAt: '2026-12-10T10:00:00Z' });
        fixture.detectChanges();
        // Asking answers nothing: back to the first step, its choices in view.
        expect(text('confirm-change-asked')).toBe('Dana was asked. For this change, choose now:');
        expect(page().querySelector('[data-testid="confirm-change-allow"]')).not.toBeNull();
        expect(page().querySelector('[data-testid="confirm-change-deny"]')).not.toBeNull();
        await click('confirm-change-allow-always');
        expect(page().querySelector('[data-testid="confirm-change-ask-owner"]')).toBeNull();
        await click('confirm-change-consent-anyway');
        expectPost('/api/assistant/consents').flush({ id: 'k-1', ...MAIN, createdAt: '' });
        expect(answers).toEqual([{ confirmationId: 'conf-1', decision: 'ALLOW' }]);
    });

    it('does not offer to ask an owner who cannot be asked', async () => {
        await show(args({ versioning: 'NEVER_ON', owner: 'Dana', canAskOwner: false }));
        await click('confirm-change-allow-always');
        expect(page().querySelector('[data-testid="confirm-change-ask-owner"]')).toBeNull();
        expect(page().querySelector('[data-testid="confirm-change-consent-anyway"]')).not.toBeNull();
    });

    it('warns where the storage has no versioning', async () => {
        await show(args({ versioning: 'NOT_SUPPORTED' }));
        expect(text('confirm-change-versioning')).toContain('no versioning');
        await click('confirm-change-allow-always');
        expect(page().querySelector('[data-testid="confirm-change-consent"]').getAttribute('data-path')).toBe('unsupported');
        expect(page().querySelector('[data-testid="confirm-change-consent-anyway"]')).not.toBeNull();
    });

    it('on a connection scoped to a prefix, gives the text to pass on, and consent under the warning', async () => {
        await show(args({ versioning: 'NEVER_ON' }));
        await click('confirm-change-allow-always');
        expect(page().querySelector('[data-testid="confirm-change-consent"]').getAttribute('data-path')).toBe('scoped');
        expect(text('confirm-change-request')).toContain('photos');
        expect(text('confirm-change-warning')).toContain('cannot be undone');
        expect(page().querySelector('[data-testid="confirm-change-turn-on"]')).toBeNull();
        await click('confirm-change-consent-anyway');
        expectPost('/api/assistant/consents').flush({ id: 'k-1', connectionId: 'c-1', bucket: 'photos', createdAt: '' });
        expect(answers).toEqual([{ confirmationId: 'conf-1', decision: 'ALLOW' }]);
    });

    // The server answers the card itself when the user moved on, so it can no longer be answered.
    it('says a card the user moved on from was not answered', async () => {
        await show(args(), 'complete', JSON.stringify({ confirmationId: 'conf-1', decision: 'NO_ANSWER' }));
        expect(text('confirm-change-outcome')).toBe('Not done: you sent another message instead. Nothing was changed.');
        expect(page().querySelector('[data-testid="confirm-change-allow"]')).toBeNull();
    });

    it('takes the focus when it comes up asking, so the keyboard reaches its answers', async () => {
        await show(args());
        await fixture.whenStable();
        expect(document.activeElement).toBe(page().querySelector('[data-testid="confirm-change-card"]'));
    });

    it('shows the answer once given, and offers nothing more', async () => {
        await show(args(), 'complete', JSON.stringify({ confirmationId: 'conf-1', decision: 'DENY' }));
        expect(text('confirm-change-outcome')).toBe('Not done.');
        expect(page().querySelector('[data-testid="confirm-change-allow"]')).toBeNull();
    });
});
