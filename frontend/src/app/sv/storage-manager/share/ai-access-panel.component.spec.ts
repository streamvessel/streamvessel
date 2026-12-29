import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { Router } from '@angular/router';
import { MessageService } from 'primeng/api';
import { BehaviorSubject, NEVER, of, throwError } from 'rxjs';
import { AiAccessPanelComponent } from './ai-access-panel.component';
import { McpTokenService } from '../../common/service/mcp/mcp-token.service';
import { SuggestedPlaceService } from '../../common/service/mcp/suggested-place.service';
import { McpToken } from '../../common/service/dto/McpToken';
import { ClipboardService } from '../../../service/clipboard.service';
import { KeyValueStorage } from '../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../service/runtime/testing/fake-key-value-storage';
import { AiPlace } from './ai-place';
import { UncopiedKeyService } from './uncopied-key.service';

const place: AiPlace = { connectionId: 'c1', bucket: 'acme-finance', keyPrefix: 'invoices/2026/', name: '2026' };
const FUTURE = '2099-01-01T00:00:00Z';

const token = (over: Partial<McpToken>): McpToken => ({
    id: 't', name: 'Key', tokenPrefix: 'svmcp_ab', kind: 'PERSONAL', scope: 'READ', filePermissions: ['LIST', 'OPEN'],
    createdAt: '2026-11-01T00:00:00Z', lastUsedAt: null, expiresAt: FUTURE, revokedAt: null, purpose: 'AGENT', ...over,
});

describe('AiAccessPanelComponent', () => {
    let fixture: ComponentFixture<AiAccessPanelComponent>;
    let panel: AiAccessPanelComponent;
    let tokens$: BehaviorSubject<McpToken[]>;
    let service: {
        tokens$: BehaviorSubject<McpToken[]>; create: ReturnType<typeof vi.fn>; revoke: ReturnType<typeof vi.fn>;
        addScope: ReturnType<typeof vi.fn>; removeScope: ReturnType<typeof vi.fn>;
    };
    let suggested: { suggest: ReturnType<typeof vi.fn> };
    let clipboard: { tryCopy: ReturnType<typeof vi.fn> };
    let router: { navigate: ReturnType<typeof vi.fn> };

    const el = (testid: string) => fixture.nativeElement.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
    const all = (testid: string) => Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${testid}"]`)) as HTMLElement[];

    function openHere(): void {
        el('ai-here-toggle')!.click();
        fixture.detectChanges();
    }

    function render(over: Partial<{ place: AiPlace; connection: AiAccessPanelComponent['connection'] }> = {}): void {
        fixture = TestBed.createComponent(AiAccessPanelComponent);
        panel = fixture.componentInstance;
        fixture.componentRef.setInput('place', over.place ?? place);
        fixture.componentRef.setInput('connection', over.connection ?? { connectionName: 'prod-s3', owned: true });
        fixture.detectChanges();
    }

    beforeEach(() => {
        tokens$ = new BehaviorSubject<McpToken[]>([]);
        service = {
            tokens$,
            create: vi.fn(() => of({ id: 'new', name: 'n', scope: 'READ', token: 'svmcp_secret', expiresAt: FUTURE })),
            revoke: vi.fn(() => of(undefined)),
            addScope: vi.fn(() => of({})),
            removeScope: vi.fn(() => of({})),
        };
        suggested = { suggest: vi.fn(() => of(true)) };
        clipboard = { tryCopy: vi.fn(async () => true) };
        router = { navigate: vi.fn() };
        TestBed.configureTestingModule({
            imports: [AiAccessPanelComponent, NoopAnimationsModule],
            providers: [
                { provide: McpTokenService, useValue: service },
                { provide: SuggestedPlaceService, useValue: suggested },
                { provide: ClipboardService, useValue: clipboard },
                { provide: Router, useValue: router },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: MessageService, useValue: { add: vi.fn() } },
            ],
        });
    });

    it('starts on Read only for 90 days, named after the app and the folder', () => {
        render();
        expect(panel.preset).toBe('read-only');
        expect(panel.expiry).toBe('90d');
        expect(panel.name).toBe('Claude Code — invoices/2026');
        panel.chooseApp('codex');
        expect(panel.name).toBe('Codex — invoices/2026');
        render({ place: { ...place, keyPrefix: 'a/'.repeat(80) } });
        expect(panel.name.length, 'a long default name is cut').toBe(100);
    });

    it('creates a key limited to the folder’s full key, and counts it as made in the share dialog', () => {
        render({ place: { ...place, keyPrefix: 'reports/2026/q3/', name: 'q3' } });
        panel.create();
        expect(service.create).toHaveBeenCalledWith(expect.objectContaining({
            name: 'Claude Code — reports/2026/q3',
            filePermissions: ['LIST', 'OPEN'],
            scopes: [{ connectionId: 'c1', bucket: 'acme-finance', keyPrefix: 'reports/2026/q3/' }],
        }), 'share_dialog');
        fixture.detectChanges();
        expect(el('ai-created-key')!.textContent).toBe('svmcp_secret');
        expect(el('mcp-snippet-claude-code')!.textContent).toContain('svmcp_secret');
        expect(el('mcp-client-picker')).toBeNull();
        expect(el('ai-prompt')!.textContent).toBe('Use the Stream Vessel tools. Work in connection prod-s3, bucket acme-finance, '
            + 'folder reports/2026/q3/. Start by listing that folder.');
    });

    it('asks before anything loses a key that is not copied, and lets go once it is', async () => {
        render();
        panel.create();
        fixture.detectChanges();
        const proceed = vi.fn();
        panel.leave(proceed);
        fixture.detectChanges();
        expect(proceed).not.toHaveBeenCalled();
        expect(el('ai-leave-confirm')).not.toBeNull();
        expect(document.activeElement).toBe(el('ai-leave-back'));
        el('ai-leave-back')!.click();
        fixture.detectChanges();
        expect(el('ai-leave-confirm')).toBeNull();

        el('ai-done')!.click();
        fixture.detectChanges();
        expect(el('ai-leave-confirm')).not.toBeNull();

        el('ai-copy-key')!.click();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(el('ai-leave-confirm')).toBeNull();
        panel.leave(proceed);
        expect(proceed).toHaveBeenCalled();
    });

    it('holds back while the key is being created, and runs the waiting step when the user closes anyway', () => {
        render();
        service.create.mockReturnValueOnce(NEVER);
        panel.create();
        const waiting = vi.fn();
        panel.leave(waiting);
        expect(waiting).not.toHaveBeenCalled();
        expect(panel.guarding).toBe(true);
        expect(panel.confirmingLeave).toBe(false);

        render();
        panel.create();
        const proceed = vi.fn();
        panel.leave(proceed);
        fixture.detectChanges();
        el('ai-leave-anyway')!.click();
        expect(proceed).toHaveBeenCalled();
    });

    it('holds the page while a key is uncopied, and answers a page change with Leave without copying or Stay', async () => {
        render();
        const uncopied = TestBed.inject(UncopiedKeyService);
        expect(uncopied.held).toBe(false);
        panel.create();
        fixture.detectChanges();
        expect(uncopied.held).toBe(true);

        const stay = uncopied.confirmLeave() as Promise<boolean>;
        fixture.detectChanges();
        expect(el('ai-leave-confirm')!.textContent).toContain('leaving this page');
        expect(el('ai-leave-anyway')!.textContent).toContain('Leave without copying');
        expect(el('ai-leave-back')!.textContent).toContain('Stay on this page');
        expect(el('ai-done')).toBeNull();
        el('ai-leave-back')!.click();
        expect(await stay).toBe(false);

        // Copying while asked keeps the user here: they chose to copy, not to go.
        const copied = uncopied.confirmLeave() as Promise<boolean>;
        el('ai-copy-key')!.click();
        expect(await copied).toBe(false);
        expect(uncopied.held).toBe(false);
        expect(uncopied.confirmLeave()).toBe(true);

        fixture.destroy();
        expect(uncopied['holders'].size).toBe(0);
    });

    it('lets the page go when the user leaves anyway, and refuses it while the key is being created', async () => {
        render();
        const uncopied = TestBed.inject(UncopiedKeyService);
        service.create.mockReturnValueOnce(NEVER);
        panel.create();
        expect(await uncopied.confirmLeave()).toBe(false);

        panel.creating = false;
        service.create.mockReturnValue(of({ id: 'new', name: 'n', scope: 'READ', token: 'svmcp_secret', expiresAt: FUTURE }));
        panel.create();
        fixture.detectChanges();
        const leaving = uncopied.confirmLeave() as Promise<boolean>;
        fixture.detectChanges();
        el('ai-leave-anyway')!.click();
        expect(await leaving).toBe(true);
        expect(uncopied.held).toBe(false);
    });

    it('warns, never refuses, where a folder shared with you holds less, and names a folder inside that holds more', () => {
        render({
            place: { connectionId: 'c1', bucket: 'acme-design', keyPrefix: 'brand/', name: 'brand' },
            connection: {
                connectionName: 'design-assets', owned: false, ownerEmail: 'lee@acme.example',
                scopes: [
                    { shareId: '1', bucket: 'acme-design', keyPrefix: 'brand/', permission: 'READ' },
                    { shareId: '2', bucket: 'acme-design', keyPrefix: 'brand/press/', permission: 'FULL' },
                ],
            },
        });
        expect(el('ai-shared-warning')).toBeNull();
        panel.preset = 'read-and-write';
        fixture.detectChanges();
        expect(el('ai-shared-warning')!.textContent).toContain(
            'lee@acme.example shared this with you as Read only. Here the app can only list and open files, except in brand/press/, which you hold as Full.');
        panel.create();
        expect(service.create).toHaveBeenCalled();
    });

    it('turns off the presets a connection shared with you can never honour here, and says why', () => {
        render({
            place: { connectionId: 'c1', bucket: 'acme-design', keyPrefix: 'brand/', name: 'brand' },
            connection: {
                connectionName: 'design-assets', owned: false, ownerEmail: 'lee@acme.example',
                scopes: [{ shareId: '1', bucket: 'acme-design', keyPrefix: 'brand/', permission: 'READ' }],
            },
        });
        expect(panel.presets.filter(option => option.disabled).map(option => option.value))
            .toEqual(['read-and-write', 'full', 'write-only']);
        expect(el('ai-shared-warning')!.textContent).toContain(
            'lee@acme.example shared this with you as Read only, so an app can only list and open files here.');
    });

    it('starts an Upload only share on the one preset it allows, so the default key can do something', () => {
        render({
            place: { connectionId: 'c1', bucket: 'acme-design', keyPrefix: 'drop/', name: 'drop' },
            connection: {
                connectionName: 'design-assets', owned: false, ownerEmail: 'lee@acme.example',
                scopes: [{ shareId: '1', bucket: 'acme-design', keyPrefix: 'drop/', permission: 'WRITE_ONLY' }],
            },
        });
        expect(panel.presets.filter(option => !option.disabled).map(option => option.value)).toEqual(['write-only']);
        expect(panel.preset).toBe('write-only');
    });

    it('keeps Expires and Name folded behind a one-line summary until asked', () => {
        render();
        expect(el('ai-expiry')).toBeNull();
        expect(el('ai-more-summary')!.textContent).toContain('Expires');
        el('ai-more-options')!.click();
        fixture.detectChanges();
        expect(el('ai-expiry')).not.toBeNull();
        expect(el('ai-key-name')).not.toBeNull();
    });

    it('names the place by what it is: a connection, a bucket or a folder', () => {
        render({ place: { connectionId: 'c1', name: 'Main' } });
        expect(el('ai-create')!.textContent).toContain('Create key for this connection');
        expect(el('ai-here')).toBeNull();
        render({ place: { connectionId: 'c1', bucket: 'acme-finance', name: 'acme-finance' } });
        expect(el('ai-create')!.textContent).toContain('Create key for this bucket');
        render();
        expect(el('ai-create')!.textContent).toContain('Create key for this folder');
    });

    it('suggests the folder to an app that signs in, and creates no key', () => {
        render();
        panel.chooseApp('claude-ai');
        fixture.detectChanges();
        expect(el('ai-create')).toBeNull();
        expect(el('ai-signs-in-note')!.textContent).toContain('Claude.ai signs in by itself');
        expect(el('mcp-oauth-url')).not.toBeNull();
        el('ai-suggest')!.click();
        fixture.detectChanges();
        expect(suggested.suggest).toHaveBeenCalledWith({ connectionId: 'c1', bucket: 'acme-finance', keyPrefix: 'invoices/2026/' });
        expect(el('ai-hinted')).not.toBeNull();
        expect(el('ai-suggest')).toBeNull();
        expect(el('ai-signin-done')).not.toBeNull();
        expect(el('ai-signs-in-access')!.textContent).toContain('on Stream Vessel’s sign-in screen');
        expect(el('mcp-oauth-callout')).toBeNull();
        expect(service.create).not.toHaveBeenCalled();
    });

    it('says so when the folder could not be suggested, and lets the user try again', () => {
        suggested.suggest.mockReturnValue(of(false));
        render();
        panel.chooseApp('claude-ai');
        fixture.detectChanges();
        el('ai-suggest')!.click();
        fixture.detectChanges();
        expect(el('ai-hinted')).toBeNull();
        expect(el('ai-suggest-error')!.textContent).toContain('Couldn’t get it ready');
        expect(el('ai-suggest')).not.toBeNull();
    });

    it('lists the active keys and apps that reach the folder, and those that reach everything apart', () => {
        tokens$.next([
            token({ id: 'here', name: 'Claude Code — invoices/2026', scopes: [{ id: 's1', connectionId: 'c1', bucket: 'acme-finance', keyPrefix: 'invoices/2026/' }] }),
            token({ id: 'above', name: 'Above', scopes: [{ id: 's2', connectionId: 'c1', bucket: 'acme-finance', keyPrefix: 'invoices/' }, { id: 's3', connectionId: 'c2' }] }),
            token({ id: 'other', name: 'Other', scopes: [{ id: 's4', connectionId: 'c1', bucket: 'acme-finance', keyPrefix: 'media/' }] }),
            token({ id: 'revoked', revokedAt: '2026-12-01T00:00:00Z', scopes: [{ connectionId: 'c1' }] }),
            token({ id: 'expired', expiresAt: '2020-01-01T00:00:00Z', scopes: [{ connectionId: 'c1' }] }),
            token({ id: 'app', purpose: 'AUTOMATION', scopes: [{ connectionId: 'c1' }] }),
            token({ id: 'all', name: 'Cursor', scopes: [] }),
        ]);
        render();
        expect(el('ai-here-toggle')!.textContent).toContain('2 AI apps reach this folder');
        expect(el('ai-here-row')).toBeNull();
        openHere();
        expect(all('ai-here-row').map(row => row.dataset['tokenId'])).toEqual(['here', 'above']);
        expect(el('ai-whole-account')!.textContent).toContain('Cursor reaches every connection, this folder included.');
        expect(all('ai-here-action').map(b => b.textContent?.trim())).toEqual(['Revoke']);
        expect(el('ai-here-manage')).not.toBeNull();
    });

    it('keeps the list unfolded across a created key', async () => {
        tokens$.next([token({ id: 'here', scopes: [{ id: 's1', connectionId: 'c1', bucket: 'acme-finance', keyPrefix: 'invoices/2026/' }] })]);
        render();
        openHere();
        panel.create();
        fixture.detectChanges();
        expect(el('ai-here-toggle')).toBeNull();
        el('ai-copy-key')!.click();
        await fixture.whenStable();
        el('ai-done')!.click();
        fixture.detectChanges();
        expect(el('ai-here-row')).not.toBeNull();
    });

    it('revokes a key that reaches only this folder, after asking', () => {
        tokens$.next([token({ id: 'here', scopes: [{ id: 's1', connectionId: 'c1', bucket: 'acme-finance', keyPrefix: 'invoices/2026/' }] })]);
        render();
        openHere();
        el('ai-here-action')!.click();
        fixture.detectChanges();
        expect(el('ai-here-confirm')!.textContent).toContain('It loses access immediately');
        el('ai-here-confirm-yes')!.click();
        expect(service.revoke).toHaveBeenCalledWith('here');
    });

    it('takes this folder off an app that reaches more, and says so when it was the last', () => {
        tokens$.next([token({ id: 'gpt', kind: 'OAUTH', name: 'ChatGPT', scopes: [
            { id: 's1', connectionId: 'c1', bucket: 'acme-finance', keyPrefix: 'invoices/2026/' },
            { id: 's2', connectionId: 'c1', bucket: 'media' },
        ] })]);
        render();
        openHere();
        expect(el('ai-here-action')!.textContent!.trim()).toBe('Remove this folder');
        service.removeScope.mockReturnValue(throwError(() => ({ status: 409, error: { errorCode: 'LastTokenScope' } })));
        el('ai-here-action')!.click();
        fixture.detectChanges();
        el('ai-here-confirm-yes')!.click();
        fixture.detectChanges();
        expect(service.removeScope).toHaveBeenCalledWith('gpt', 's1');
        expect(el('ai-here-error')!.textContent).toContain('Disconnect it instead');
        expect(el('ai-here-action')!.textContent!.trim()).toBe('Disconnect');
    });

    it('names a key\'s history when adding the folder to it, so a purging key never reads as Read only', () => {
        tokens$.next([
            token({
                id: 'cleanup', name: 'Cleanup', filePermissions: ['LIST', 'OPEN', 'HISTORY', 'PURGE_HISTORY'],
                scopes: [{ id: 's1', connectionId: 'c1', bucket: 'reports' }]
            }),
        ]);
        render();
        expect(panel.extendOptions[0].detail).toContain('Read only · History, delete forever · reports');
        panel.throughChanged('existing');
        fixture.detectChanges();
        expect(el('ai-extend-warning')!.textContent)
            .toContain('Cleanup has read only access, and can delete old versions forever, everywhere it reaches');
    });

    it('adds the folder to a key or app the user already has, saying what it will be able to do here', () => {
        tokens$.next([
            token({ id: 'gpt', kind: 'OAUTH', name: 'Claude.ai', filePermissions: ['LIST', 'OPEN', 'WRITE'], scopes: [{ id: 's1', connectionId: 'c1', bucket: 'reports' }] }),
            token({ id: 'all', name: 'Everything', scopes: [] }),
        ]);
        render();
        expect(panel.extendable.map(t => t.id)).toEqual(['gpt']);
        expect(panel.extendOptions[0].label).toBe('Claude.ai · Signs in');
        expect(panel.extendOptions[0].detail).toContain('Connected');
        expect(panel.extendOptions[0].detail).toContain('Read and write · reports');
        panel.throughChanged('existing');
        fixture.detectChanges();
        expect(el('ai-extend-warning')!.textContent).toContain('Claude.ai has read and write access everywhere it reaches');
        el('ai-extend-submit')!.click();
        expect(service.addScope).toHaveBeenCalledWith('gpt', { connectionId: 'c1', bucket: 'acme-finance', keyPrefix: 'invoices/2026/' });
    });

    it('explains a place the key already has', () => {
        tokens$.next([token({ id: 'k', name: 'Old', scopes: [{ id: 's1', connectionId: 'c1', bucket: 'reports' }] })]);
        render();
        service.addScope.mockReturnValue(throwError(() => ({ status: 409, error: { errorCode: 'TokenScopeDuplicate' } })));
        panel.throughChanged('existing');
        panel.extend();
        fixture.detectChanges();
        expect(el('ai-extend-error')!.textContent).toContain('Old already reaches “2026”.');
    });

    it('opens the AI apps page from a key that reaches every connection', () => {
        tokens$.next([token({ id: 'all', scopes: [] })]);
        render();
        el('ai-whole-manage')!.click();
        expect(router.navigate).toHaveBeenCalledWith(['/mcp']);
    });
});
