import type { Mock } from 'vitest';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { SelectModule } from 'primeng/select';
import { SelectButtonModule } from 'primeng/selectbutton';
import { Subject, of } from 'rxjs';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { ClipboardService } from '../../../service/clipboard.service';
import { BatchPresignResult } from '../service/dto/BatchPresignResult';
import { ExplorerItem } from '../common/explorer-item';
import { MAX_PRESIGN_FILES, PresignedLinksPanelComponent } from './presigned-links-panel.component';
import { formatLinks } from './link-formats';

const item = (id: string, isFolder = false): ExplorerItem => ({ id, parentId: '', name: id, displayPath: id, isFolder, extension: isFolder ? '' : 'txt' });

describe('PresignedLinksPanelComponent', () => {
    let fixture: ComponentFixture<PresignedLinksPanelComponent>;
    let shareBatch: Mock;
    let copy: Mock;
    const panel = () => fixture.componentInstance;
    const el = () => fixture.nativeElement as HTMLElement;

    function create(items: ExplorerItem[]): void {
        fixture = TestBed.createComponent(PresignedLinksPanelComponent);
        panel().storageDescriptor = { connectionId: 'c', rootId: 'b' };
        panel().items = items;
        fixture.detectChanges();
    }

    beforeEach(() => {
        shareBatch = vi.fn();
        copy = vi.fn().mockResolvedValue(undefined);
        TestBed.configureTestingModule({
            declarations: [PresignedLinksPanelComponent],
            imports: [FormsModule, SelectModule, SelectButtonModule, NoopAnimationsModule],
            providers: [
                { provide: ConnectorRegistry, useValue: { for: () => ({ shareBatch }) } },
                { provide: ClipboardService, useValue: { copy } },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
    });

    it('signs nothing until asked, and leaves folders out', () => {
        create([item('a.txt'), item('b.txt'), item('dir/', true)]);
        expect(shareBatch).not.toHaveBeenCalled();
        expect(el().querySelector('[data-testid="bulk-share-start"]')).not.toBeNull();
        expect(el().querySelector('[data-testid="bulk-share-skipped"]')!.textContent).toContain('1 folder is left out');
        expect(panel().keys).toEqual(['a.txt', 'b.txt']);
    });

    it('signs for seven days by default and counts links as they arrive', fakeAsync(() => {
        const results = new Subject<BatchPresignResult>();
        shareBatch.mockReturnValue(results);
        create([item('a.txt'), item('b.txt')]);
        panel().start();
        expect(shareBatch).toHaveBeenCalledTimes(1);
        expect(shareBatch).toHaveBeenCalledWith(expect.anything(), ['a.txt', 'b.txt'], 7 * 24 * 3600);
        results.next({ key: 'a.txt', presignedLink: 'https://x/a' });
        fixture.detectChanges();
        expect(el().querySelector('[data-testid="bulk-share-status"]')!.textContent).toContain('Signing 1 of 2');
        results.next({ key: 'b.txt', error: 'AccessDenied' });
        results.complete();
        fixture.detectChanges();
        tick();
        expect(el().querySelector('[data-testid="bulk-share-status"]')!.textContent).toContain('1 of 2 links ready');
        expect(el().querySelector('[data-testid="bulk-share-failed"]')!.textContent).toContain('b.txt');
    }));

    it('stops before the next file and keeps what is done', () => {
        const results = new Subject<BatchPresignResult>();
        shareBatch.mockReturnValue(results);
        create([item('a.txt'), item('b.txt')]);
        panel().start();
        results.next({ key: 'a.txt', presignedLink: 'https://x/a' });
        panel().stop();
        expect(results.observed).toBe(false);
        expect(panel().state).toBe('done');
        expect(panel().signed.length).toBe(1);
        expect(panel().done).toBe(1);
    });

    it('retries only the files that failed', () => {
        shareBatch.mockReturnValue(of({ key: 'a.txt', presignedLink: 'https://x/a' }, { key: 'b.txt', error: 'boom' }));
        create([item('a.txt'), item('b.txt')]);
        panel().start();
        shareBatch.mockReturnValue(of({ key: 'b.txt', presignedLink: 'https://x/b' }));
        panel().retryFailed();
        expect(vi.mocked(shareBatch).mock.lastCall[1]).toEqual(['b.txt']);
        expect(panel().signed.map(r => r.key)).toEqual(['a.txt', 'b.txt']);
        expect(panel().failed).toEqual([]);
    });

    it('retries at the expiry the other links have, even after the dropdown changed', () => {
        shareBatch.mockReturnValue(of({ key: 'a.txt', presignedLink: 'https://x/a' }, { key: 'b.txt', error: 'boom' }));
        create([item('a.txt'), item('b.txt')]);
        panel().start();
        panel().seconds = 3600;
        panel().retryFailed();
        expect(vi.mocked(shareBatch).mock.lastCall[2]).toBe(7 * 24 * 3600);
    });

    it('signs the files a Stop left out', () => {
        const results = new Subject<BatchPresignResult>();
        shareBatch.mockReturnValue(results);
        create([item('a.txt'), item('b.txt'), item('c.txt')]);
        panel().start();
        results.next({ key: 'a.txt', presignedLink: 'https://x/a' });
        panel().stop();
        fixture.detectChanges();
        expect(panel().remaining).toBe(2);
        expect(el().querySelector('[data-testid="bulk-share-remaining"]')).not.toBeNull();
        shareBatch.mockReturnValue(of());
        panel().signRemaining();
        expect(vi.mocked(shareBatch).mock.lastCall[1]).toEqual(['b.txt', 'c.txt']);
    });

    it('waits for "Create links again" after the expiry changes', () => {
        shareBatch.mockReturnValue(of({ key: 'a.txt', presignedLink: 'https://x/a' }));
        create([item('a.txt'), item('b.txt')]);
        panel().start();
        panel().seconds = 3600;
        fixture.detectChanges();
        expect(shareBatch).toHaveBeenCalledTimes(1);
        expect(el().querySelector('[data-testid="bulk-share-again"]')).not.toBeNull();
    });

    it('copies in the chosen format', () => {
        shareBatch.mockReturnValue(of({ key: 'dir/a.txt', presignedLink: 'https://x/a' }));
        create([item('dir/a.txt'), item('b.txt')]);
        panel().start();
        panel().format = 'markdown';
        panel().copyAll();
        expect(copy).toHaveBeenCalledWith('- [a.txt](https://x/a)', 'Copied 1 link');
    });

    it('refuses more files than one run signs', () => {
        create(Array.from({ length: MAX_PRESIGN_FILES + 1 }, (_, i) => item(`f${i}.txt`)));
        expect(el().querySelector('[data-testid="bulk-share-too-many"]')).not.toBeNull();
        panel().start();
        expect(shareBatch).not.toHaveBeenCalled();
    });

    it('shows a few links, then all of them on request', () => {
        shareBatch.mockReturnValue(of(...Array.from({ length: 8 }, (_, i) => ({ key: `f${i}`, presignedLink: `https://x/${i}` }))));
        create(Array.from({ length: 8 }, (_, i) => item(`f${i}`)));
        panel().start();
        fixture.detectChanges();
        expect(el().querySelectorAll('[data-testid="bulk-share-row"]').length).toBe(5);
        (el().querySelector('[data-testid="bulk-share-show-all"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(el().querySelectorAll('[data-testid="bulk-share-row"]').length).toBe(8);
    });
});

describe('formatLinks', () => {
    const results: BatchPresignResult[] = [
        { key: 'p/a.txt', presignedLink: 'https://x/a' }, { key: 'b.txt', error: 'no' }, { key: 'c.txt', presignedLink: 'https://x/c' },
    ];

    it('writes plain, Markdown and JSON, leaving failures out', () => {
        expect(formatLinks(results, 'plain')).toBe('https://x/a\nhttps://x/c');
        expect(formatLinks(results, 'markdown')).toBe('- [a.txt](https://x/a)\n- [c.txt](https://x/c)');
        expect(JSON.parse(formatLinks(results, 'json'))).toEqual([{ key: 'p/a.txt', url: 'https://x/a' }, { key: 'c.txt', url: 'https://x/c' }]);
    });
});
