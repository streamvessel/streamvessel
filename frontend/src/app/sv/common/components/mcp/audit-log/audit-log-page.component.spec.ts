import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';
import { AuditLogPageComponent, FILTER_STORAGE_KEY, TIME_ZONE_STORAGE_KEY, tokenGroups } from './audit-log-page.component';
import { AuditLogService } from '../../../service/mcp/audit-log.service';
import { McpSettingsService } from '../../../service/mcp/mcp-settings.service';
import { McpTokenService } from '../../../service/mcp/mcp-token.service';
import { S3BackendConnectionService } from '../../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { FolderOpener } from '../../../../storage-manager/service/folder-opener.service';
import { AppMessagesService } from '../../../../../service/app-messages.service';
import { AuthService } from '../../../../../service/auth.service';
import { ClipboardService } from '../../../../../service/clipboard.service';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../../service/runtime/testing/fake-key-value-storage';
import { AuditLogEntry, AuditLogPage } from '../../../service/dto/AuditLog';
import { McpToken } from '../../../service/dto/McpToken';
import { spyObj } from '../../../../../../testing/spy-obj';

/** Stands in for the browser's observer, which would read on by itself whenever the footer shows. */
class FooterObserver {
    static report: IntersectionObserverCallback | null = null;

    constructor(callback: IntersectionObserverCallback) {
        FooterObserver.report = callback;
    }

    observe(): void { /* reports only when a test says so */ }
    unobserve(): void { /* nothing to stop */ }
    disconnect(): void { /* nothing to stop */ }

    static footerNear(): void {
        FooterObserver.report!([{ isIntersecting: true } as IntersectionObserverEntry], null);
    }
}

function auditEntry(id: string, createdAt = '2026-12-15T09:05:07.000Z', overrides: Partial<AuditLogEntry> = {}): AuditLogEntry {
    return {
        id, createdAt, action: 'read_object', outcome: 'OK', durationMs: 40,
        tokenId: 't1', tokenName: 'laptop', tokenKind: 'PERSONAL', tokenRevoked: false,
        connectionId: 'c1', connectionName: 'Backups', bucket: 'photos', objectKey: '2026/a.jpg', target: null,
        ...overrides,
    };
}

function page(items: AuditLogEntry[], nextCursor: string | null = null): AuditLogPage {
    return { items, nextCursor };
}

describe('AuditLogPageComponent', () => {

    let fixture: ComponentFixture<AuditLogPageComponent>;
    let component: AuditLogPageComponent;
    let api: MockedObject<AuditLogService>;
    let settings: MockedObject<McpSettingsService>;
    let tokens: MockedObject<McpTokenService>;
    let connections: MockedObject<S3BackendConnectionService>;
    let messages: MockedObject<AppMessagesService>;
    let folderOpener: MockedObject<FolderOpener>;
    let storage: FakeKeyValueStorage;
    let signedIn$: BehaviorSubject<boolean>;

    function el(testId: string): HTMLElement | null {
        return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    }

    function all(testId: string): HTMLElement[] {
        return Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${testId}"]`));
    }

    async function create(): Promise<void> {
        fixture = TestBed.createComponent(AuditLogPageComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    }

    beforeEach(async () => {
        vi.stubGlobal('IntersectionObserver', FooterObserver);
        sessionStorage.removeItem(FILTER_STORAGE_KEY);
        api = spyObj<AuditLogService>('AuditLogService', ['page', 'actions', 'export']);
        api.page.mockReturnValue(of(page([auditEntry('e1')])));
        api.actions.mockReturnValue(of(['list_objects', 'read_object']));
        settings = spyObj<McpSettingsService>('McpSettingsService', ['get']);
        settings.get.mockReturnValue(of({ auditLogEnabled: true }));
        tokens = spyObj<McpTokenService>('McpTokenService', ['list']);
        tokens.list.mockReturnValue(of([{ id: 't1', name: 'laptop' } as McpToken]));
        connections = spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['getConnections']);
        connections.getConnections.mockReturnValue(of([{ connectionId: 'c1', connectionName: 'Backups' } as any]));
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showWarn', 'showError']);
        folderOpener = spyObj<FolderOpener>('FolderOpener', ['open']);
        storage = new FakeKeyValueStorage();
        signedIn$ = new BehaviorSubject(true);

        await TestBed.configureTestingModule({
            imports: [AuditLogPageComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: AuditLogService, useValue: api },
                { provide: McpSettingsService, useValue: settings },
                { provide: McpTokenService, useValue: tokens },
                { provide: S3BackendConnectionService, useValue: connections },
                { provide: AppMessagesService, useValue: messages },
                { provide: KeyValueStorage, useValue: storage },
                { provide: AuthService, useValue: { signedIn$, login: vi.fn() } },
                { provide: ClipboardService, useValue: spyObj<ClipboardService>('ClipboardService', ['copy']) },
            ],
        })
            .overrideComponent(AuditLogPageComponent, { set: { providers: [{ provide: FolderOpener, useValue: folderOpener }] } })
            .compileComponents();
    });

    afterEach(() => {
        sessionStorage.removeItem(FILTER_STORAGE_KEY);
        vi.unstubAllGlobals();
    });

    it('shows the first page under a day heading, with names for the filters', async () => {
        await create();

        expect(api.page).toHaveBeenCalledTimes(1);
        expect(all('audit-log-row').length).toBe(1);
        expect(all('audit-log-day').length).toBe(1);
        expect(component.actionOptions.map(option => option.label)).toEqual(['List objects', 'Read object']);
        expect(component.connectionOptions).toEqual([{ label: 'Backups', value: 'c1' }]);
        expect(el('audit-log-more')).toBeNull();
        expect(el('audit-log-recording-off')).toBeNull();
    });

    it('loads nothing while signed out, and starts once signed in', async () => {
        signedIn$.next(false);
        await create();

        expect(api.page).not.toHaveBeenCalled();
        expect(el('audit-log-signed-out')).not.toBeNull();

        signedIn$.next(true);
        fixture.detectChanges();
        expect(api.page).toHaveBeenCalledTimes(1);
    });

    it('appends the next page with its cursor, and stops at the last', async () => {
        api.page.mockReturnValueOnce(of(page([auditEntry('e1')], 'next')))
            .mockReturnValueOnce(of(page([auditEntry('e2', '2026-12-14T09:00:00.000Z')])));
        await create();

        el('audit-log-more')!.click();
        fixture.detectChanges();

        expect(api.page.mock.calls[1][1]).toBe('next');
        expect(component.rows.map(row => row.id)).toEqual(['e1', 'e2']);
        expect(all('audit-log-day').length).toBe(2);
        expect(el('audit-log-more')).toBeNull();
    });

    it('continues the range the first page read, though a preset moves with the clock', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(new Date('2026-12-15T10:00:00.000Z'));
            api.page.mockReturnValueOnce(of(page([auditEntry('e1')], 'next')))
                .mockReturnValueOnce(of(page([auditEntry('e2')])));
            await create();
            vi.setSystemTime(new Date('2026-12-15T10:20:00.000Z'));

            component.loadMore();

            expect(api.page.mock.calls[1][0]).toBe(api.page.mock.calls[0][0]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('reads the Action options again on Refresh', async () => {
        await create();

        el('audit-log-refresh')!.click();

        expect(api.actions).toHaveBeenCalledTimes(2);
        expect(api.page).toHaveBeenCalledTimes(2);
    });

    it('keeps the rows when the next page fails, and offers it again', async () => {
        api.page.mockReturnValueOnce(of(page([auditEntry('e1')], 'next')))
            .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 502 })));
        await create();

        el('audit-log-more')!.click();
        fixture.detectChanges();

        expect(component.rows.length).toBe(1);
        expect(el('audit-log-more-failed')).not.toBeNull();
        expect(el('audit-log-more')).not.toBeNull();
    });

    it('reads on when the end of the list scrolls near, without moving focus', async () => {
        api.page.mockReturnValueOnce(of(page([auditEntry('e1')], 'next')))
            .mockReturnValueOnce(of(page([auditEntry('e2')])));
        await create();
        const focused = document.activeElement;

        FooterObserver.footerNear();
        fixture.detectChanges();
        await new Promise(resolve => setTimeout(resolve));

        expect(api.page.mock.calls[1][1]).toBe('next');
        expect(component.rows.map(row => row.id)).toEqual(['e1', 'e2']);
        expect(document.activeElement).toBe(focused);
    });

    it('moves focus to the first new row when Load more held focus as scrolling read on', async () => {
        const next = new Subject<AuditLogPage>();
        api.page.mockReturnValueOnce(of(page([auditEntry('e1')], 'next')))
            .mockReturnValueOnce(next);
        await create();
        // Tabbing to the button scrolls it near, which starts the read before Enter can.
        el('audit-log-more')!.focus();
        const before = el('audit-log-more');
        FooterObserver.footerNear();
        fixture.detectChanges();
        expect(before).toBe(el('audit-log-more'));
        expect(document.activeElement).toBe(el('audit-log-more'));

        next.next(page([auditEntry('e2', '2026-12-14T09:00:00.000Z')]));
        fixture.detectChanges();
        const focus = vi.spyOn(all('audit-log-toggle')[1], 'focus');
        await new Promise(resolve => setTimeout(resolve));

        expect(focus).toHaveBeenCalled();
    });

    it('waits for Try again after a page failed, rather than retrying on every scroll', async () => {
        api.page.mockReturnValueOnce(of(page([auditEntry('e1')], 'next')))
            .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 502 })))
            .mockReturnValueOnce(of(page([auditEntry('e2')])));
        await create();

        FooterObserver.footerNear();
        FooterObserver.footerNear();
        expect(api.page).toHaveBeenCalledTimes(2);

        el('audit-log-more')!.click();
        expect(api.page).toHaveBeenCalledTimes(3);
        expect(component.rows.map(row => row.id)).toEqual(['e1', 'e2']);
    });

    it('says the log is not offered here when the server answers 404', async () => {
        api.page.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
        await create();

        expect(el('audit-log-unavailable')).not.toBeNull();
        expect(el('audit-log-error')).toBeNull();
    });

    it('shows an error with a retry for any other failure', async () => {
        api.page.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 500 })));
        await create();

        expect(el('audit-log-error')).not.toBeNull();
        el('audit-log-retry')!.click();
        fixture.detectChanges();
        expect(all('audit-log-row').length).toBe(1);
    });

    it('tells an empty log from a filter that matches nothing', async () => {
        api.page.mockReturnValue(of(page([])));
        await create();
        expect(el('audit-log-empty')!.textContent).not.toContain('Clear filters');
        expect(el('audit-log-empty-clear')).toBeNull();

        component.onOutcomes(['ERROR']);
        fixture.detectChanges();
        expect(el('audit-log-empty-clear')).not.toBeNull();
    });

    it('says when recording is off', async () => {
        settings.get.mockReturnValue(of({ auditLogEnabled: false }));
        await create();

        expect(el('audit-log-recording-off')).not.toBeNull();
    });

    it('reloads on a filter, shows it as a chip, and keeps it in the tab, never the URL', async () => {
        await create();
        const before = location.href;

        component.onOutcomes(['ERROR']);
        fixture.detectChanges();

        expect(api.page).toHaveBeenCalledTimes(2);
        expect(api.page.mock.calls[1][0].outcomes).toEqual(['ERROR']);
        expect(all('audit-log-chip').map(chip => chip.textContent!.trim())).toEqual(['Result: Failed']);
        expect(JSON.parse(sessionStorage.getItem(FILTER_STORAGE_KEY)!).outcomes).toEqual(['ERROR']);
        expect(location.href).toBe(before);
    });

    it('clears the narrowing but keeps the time range', async () => {
        await create();
        component.onPreset('week');
        component.narrowTo({ kind: 'token', value: 't1' });
        component.narrowTo({ kind: 'bucket', value: 'photos' });
        fixture.detectChanges();
        expect(component.chips.map(chip => chip.label)).toEqual(['App: laptop', 'Bucket: photos']);

        el('audit-log-clear')!.click();
        fixture.detectChanges();

        expect(component.chips).toEqual([]);
        expect(component.filter.preset).toBe('week');
        expect(api.page.mock.lastCall![0].tokenIds).toEqual([]);
    });

    it('narrows from a row to that one value, keeping the other kinds of filter', async () => {
        await create();
        component.narrowTo({ kind: 'action', value: 'read_object' });
        component.narrowTo({ kind: 'token', value: 't1' });
        component.narrowTo({ kind: 'action', value: 'delete_object' });

        expect(component.filter.actions).toEqual(['delete_object']);
        expect(component.filter.tokenIds).toEqual(['t1']);
        expect(api.page.mock.lastCall![0].actions).toEqual(['delete_object']);
    });

    it('reads the filter the tab kept', async () => {
        sessionStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify({ preset: 'hour', outcomes: ['REFUSED'] }));
        await create();

        expect(component.filter.preset).toBe('hour');
        expect(api.page.mock.calls[0][0].outcomes).toEqual(['REFUSED']);
    });

    it('applies the search after a pause in typing', async () => {
        vi.useFakeTimers();
        try {
            await create();
            component.onSearchInput('q');
            component.onSearchInput('q4');
            vi.advanceTimersByTime(299);
            expect(api.page).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(1);
            expect(api.page).toHaveBeenCalledTimes(2);
            expect(api.page.mock.lastCall![0].search).toBe('q4');
        } finally {
            vi.useRealTimers();
        }
    });

    it('applies a search typed again after its chip was removed', async () => {
        vi.useFakeTimers();
        try {
            await create();
            component.onSearchInput('invoice');
            vi.advanceTimersByTime(300);
            component.removeChip(component.chips[0]);
            expect(api.page.mock.lastCall![0].search).toBeUndefined();

            component.onSearchInput('invoice');
            vi.advanceTimersByTime(300);

            expect(api.page.mock.lastCall![0].search).toBe('invoice');
            expect(api.page).toHaveBeenCalledTimes(4);
        } finally {
            vi.useRealTimers();
        }
    });

    it('drops a search still waiting to apply when the filters are cleared', async () => {
        vi.useFakeTimers();
        try {
            await create();
            component.onSearchInput('abc');
            component.clearFilters();
            vi.advanceTimersByTime(300);

            expect(api.page.mock.lastCall![0].search).toBeUndefined();
            expect(component.chips).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('counts a custom range on the clock shown, and reads it again when the clock changes', async () => {
        sessionStorage.setItem(FILTER_STORAGE_KEY,
            JSON.stringify({ preset: 'custom', customFrom: '2026-12-01', customTo: '2026-12-02' }));
        await create();

        component.setTimeZone('utc');

        expect(api.page.mock.lastCall![0].from).toBe('2026-12-01T00:00:00.000Z');
        expect(api.page.mock.lastCall![0].to).toBe('2026-12-03T00:00:00.000Z');
    });

    it('picks the last 7 days when a custom range is first chosen', async () => {
        await create();

        component.onPreset('custom');

        expect(component.filter.customFrom).not.toBeNull();
        expect(component.customRange!.length).toBe(2);
        expect(api.page.mock.lastCall![0].to).toBeDefined();
        expect(api.actions).toHaveBeenCalledTimes(2);
    });

    it('unfolds a row into its details', async () => {
        await create();

        el('audit-log-toggle')!.click();
        fixture.detectChanges();

        expect(el('audit-log-details')).not.toBeNull();
        expect(el('audit-log-toggle')!.getAttribute('aria-expanded')).toBe('true');
    });

    it('keeps the clock the reader chose', async () => {
        await storage.set(TIME_ZONE_STORAGE_KEY, 'utc');
        await create();

        expect(component.timeZone).toBe('utc');
        component.setTimeZone('local');
        expect(await storage.get(TIME_ZONE_STORAGE_KEY)).toBe('local');
    });

    describe('download', () => {
        let click: ReturnType<typeof vi.spyOn>;

        beforeEach(() => {
            click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        });

        it('saves the CSV for the filter on screen', async () => {
            api.export.mockReturnValue(of({ blob: new Blob(['x']), truncated: false }));
            await create();
            component.onOutcomes(['OK']);

            el('audit-log-export')!.click();

            expect(api.export.mock.calls[0][0].outcomes).toEqual(['OK']);
            expect(click).toHaveBeenCalledTimes(1);
            const link = click.mock.contexts[0] as HTMLAnchorElement;
            expect(link.download).toMatch(/^activity-log_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);
            expect(messages.showWarn).not.toHaveBeenCalled();
            expect(component.exporting).toBe(false);
        });

        it('warns when the file was cut short', async () => {
            api.export.mockReturnValue(of({ blob: new Blob(['x']), truncated: true }));
            await create();

            component.download();

            expect(messages.showWarn).toHaveBeenCalledTimes(1);
        });

        it('asks to wait while another download is prepared, and reports any other failure', async () => {
            api.export.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 429 })))
                .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 500 })));
            await create();

            component.download();
            component.download();

            expect(messages.showWarn).toHaveBeenCalledWith('A download is already being prepared. Try again in a moment.');
            expect(messages.showError).toHaveBeenCalledTimes(1);
            expect(click).not.toHaveBeenCalled();
        });

        it('does not start a second download while one runs', async () => {
            api.export.mockReturnValue(new Subject());
            await create();

            component.download();
            component.download();

            expect(api.export).toHaveBeenCalledTimes(1);
        });
    });

    it('opens the folder a row touched', async () => {
        folderOpener.open.mockReturnValue(of('opened' as any));
        await create();

        component.openFolder(auditEntry('e1', undefined, { objectKey: '2026/12/a.jpg' }));
        component.openFolder(auditEntry('e2', undefined, { objectKey: 'docs/' }));

        expect(folderOpener.open).toHaveBeenCalledWith('c1', 'photos', '2026/12/', { includeShared: true });
        expect(folderOpener.open).toHaveBeenCalledWith('c1', 'photos', 'docs/', { includeShared: true });
    });
});

describe('tokenGroups', () => {
    it('groups apps, tokens and app tokens, marks revoked ones, and always offers rows made on the web', () => {
        const groups = tokenGroups([
            { id: 'b', name: 'zeta', kind: 'PERSONAL' } as McpToken,
            { id: 'a', name: 'alpha', kind: 'PERSONAL', revokedAt: '2026-01-01T00:00:00Z' } as McpToken,
            { id: 'o', name: 'Claude', kind: 'OAUTH' } as McpToken,
            { id: 'n', name: 'n8n', kind: 'PERSONAL', purpose: 'AUTOMATION' } as McpToken,
        ]);

        expect(groups.map(group => [group.label, group.items.map(item => item.label)])).toEqual([
            ['Connected apps', ['Claude']],
            ['MCP tokens', ['alpha (revoked)', 'zeta']],
            ['App tokens', ['n8n']],
            ['Other', ['Made on the web']],
        ]);
    });
});
