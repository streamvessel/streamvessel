import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AuditLogDetailsComponent, AuditLogQuickFilter } from './audit-log-details.component';
import { AuditLogEntry } from '../../../service/dto/AuditLog';
import { ClipboardService } from '../../../../../service/clipboard.service';
import { spyObj } from '../../../../../../testing/spy-obj';

function auditEntry(overrides: Partial<AuditLogEntry> = {}): AuditLogEntry {
    return {
        id: 'e1', createdAt: '2026-12-15T09:05:07.000Z', action: 'read_object', outcome: 'OK', durationMs: 40,
        tokenId: 't1', tokenName: 'laptop', tokenKind: 'PERSONAL', tokenRevoked: false,
        connectionId: 'c1', connectionName: 'Backups', bucket: 'photos', objectKey: '2026/a.jpg', target: null,
        ...overrides,
    } as AuditLogEntry;
}

describe('AuditLogDetailsComponent', () => {

    let fixture: ComponentFixture<AuditLogDetailsComponent>;
    let clipboard: MockedObject<ClipboardService>;
    let narrowed: AuditLogQuickFilter[];
    let opened: AuditLogEntry[];

    function el(testId: string): HTMLElement | null {
        return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    }

    function render(entry: AuditLogEntry): void {
        fixture = TestBed.createComponent(AuditLogDetailsComponent);
        fixture.componentRef.setInput('entry', entry);
        narrowed = [];
        opened = [];
        fixture.componentInstance.narrow.subscribe(quick => narrowed.push(quick));
        fixture.componentInstance.openFolder.subscribe(row => opened.push(row));
        fixture.detectChanges();
    }

    beforeEach(async () => {
        clipboard = spyObj<ClipboardService>('ClipboardService', ['copy']);
        clipboard.copy.mockResolvedValue(undefined);
        await TestBed.configureTestingModule({
            imports: [AuditLogDetailsComponent],
            providers: [{ provide: ClipboardService, useValue: clipboard }],
        }).compileComponents();
    });

    it('shows every value whole, with the tool name and both clocks', () => {
        render(auditEntry({ target: 'photos/2027/a.jpg' }));
        const text = el('audit-log-details')!.textContent!;

        expect(text).toContain('Read object');
        expect(text).toContain('read_object');
        expect(text).toContain('The call ran and answered.');
        expect(text).toContain('Dec 15, 2026, 09:05:07 UTC');
        expect(text).toContain('laptop');
        expect(text).toContain('MCP token');
        expect(el('audit-log-key')!.textContent).toBe('2026/a.jpg');
        expect(el('audit-log-target')!.textContent).toBe('photos/2027/a.jpg');
        expect(el('audit-log-revoked')).toBeNull();
    });

    it('marks a revoked token and a connection the reader no longer has', () => {
        render(auditEntry({ tokenRevoked: true, connectionName: null }));

        expect(el('audit-log-revoked')).not.toBeNull();
        expect(el('audit-log-connection-gone')).not.toBeNull();
        expect(el('audit-log-open-folder')).toBeNull();
    });

    it('says a row no token wrote was made on the web, with nothing to filter by', () => {
        render(auditEntry({ tokenId: null, tokenName: null, tokenKind: null, connectionId: null, connectionName: null,
            bucket: null, objectKey: null, action: 'trusted_redirect_uri_added' }));

        expect(el('audit-log-details')!.textContent).toContain('Made on the web');
        expect(el('audit-log-narrow-token')).toBeNull();
        expect(el('audit-log-narrow-connection')).toBeNull();
        expect(el('audit-log-narrow-bucket')).toBeNull();
        expect(el('audit-log-open-folder')).toBeNull();
    });

    it('narrows the log to one of its values', () => {
        render(auditEntry());

        el('audit-log-narrow-action')!.click();
        el('audit-log-narrow-token')!.click();
        el('audit-log-narrow-connection')!.click();
        el('audit-log-narrow-bucket')!.click();

        expect(narrowed).toEqual([
            { kind: 'action', value: 'read_object' }, { kind: 'token', value: 't1' },
            { kind: 'connection', value: 'c1' }, { kind: 'bucket', value: 'photos' },
        ]);
    });

    it('copies the key and the entry id, and opens the folder', () => {
        const entry = auditEntry();
        render(entry);

        el('audit-log-copy-key')!.click();
        el('audit-log-copy-id')!.click();
        el('audit-log-open-folder')!.click();

        expect(clipboard.copy).toHaveBeenCalledWith('2026/a.jpg', 'Key copied');
        expect(clipboard.copy).toHaveBeenCalledWith('e1', 'Entry id copied');
        expect(opened).toEqual([entry]);
    });
});
