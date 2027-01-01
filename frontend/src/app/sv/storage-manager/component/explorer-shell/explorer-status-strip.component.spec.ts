import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ButtonModule } from 'primeng/button';
import { ExplorerStatusStripComponent } from './explorer-status-strip.component';
import { ExplorerClipboardService } from '../../file-actions/clipboard/explorer-clipboard.service';
import { ExplorerItem, parentOf } from '../../common/explorer-item';

describe('ExplorerStatusStripComponent', () => {
    let clipboard: ExplorerClipboardService;
    let fixture: ComponentFixture<ExplorerStatusStripComponent>;

    const sd = { connectionId: 'c', rootId: 'b' } as any;
    const file = (name: string): ExplorerItem => ({ id: `a/${name}`, parentId: parentOf(`a/${name}`), displayPath: `a/${name}`,
        name, isFolder: false, extension: 'txt' });

    beforeEach(() => {
        clipboard = new ExplorerClipboardService();
        TestBed.configureTestingModule({
            declarations: [ExplorerStatusStripComponent],
            imports: [ButtonModule],
            providers: [{ provide: ExplorerClipboardService, useValue: clipboard }],
        });
        fixture = TestBed.createComponent(ExplorerStatusStripComponent);
        fixture.detectChanges();
    });

    const status = () => fixture.nativeElement.querySelector('[data-testid="explorer-status-strip"]');
    const selection = () => fixture.nativeElement.querySelector('[data-testid="explorer-selection-count"]');
    const clipboardStatus = () => fixture.nativeElement.querySelector('[data-testid="clipboard-strip"]');

    it('keeps its selection announcement mounted while the visible strip is empty', () => {
        const announcement = fixture.nativeElement.querySelector('[data-testid="explorer-selection-announcement"]');

        expect(status()).toBeNull();
        expect(announcement.getAttribute('aria-live')).toBe('polite');
        expect(announcement.textContent.trim()).toBe('');

        fixture.componentInstance.selectionCount = 2;
        fixture.detectChanges();

        expect(announcement.textContent.trim()).toBe('2 selected');
    });

    it('shows selection status in the bottom strip without clipboard content', () => {
        fixture.componentInstance.selectionCount = 2;
        fixture.detectChanges();

        expect(status()).not.toBeNull();
        expect(selection().textContent.trim()).toBe('2 selected');
        expect(clipboardStatus()).toBeNull();
    });

    it('names a single held item and how it will move', () => {
        clipboard.set(sd, [file('x.txt')], 'copy');
        fixture.detectChanges();

        expect(clipboardStatus().textContent).toContain('x.txt');
        expect(clipboardStatus().textContent).toContain('Copied');
    });

    it('counts a multi-item hold rather than naming them', () => {
        clipboard.set(sd, [file('x.txt'), file('y.txt'), file('z.txt')], 'move');
        fixture.detectChanges();

        expect(clipboardStatus().textContent).toContain('3 items');
        expect(clipboardStatus().textContent).toContain('Cut');
    });

    it('shows selection and clipboard information together in one strip', () => {
        fixture.componentInstance.selectionCount = 2;
        clipboard.set(sd, [file('x.txt')], 'copy');
        fixture.detectChanges();

        expect(status()).not.toBeNull();
        expect(selection().textContent.trim()).toBe('2 selected');
        expect(clipboardStatus().textContent).toContain('Copied x.txt');
    });

    it('Clear removes clipboard information but keeps an active selection visible', () => {
        fixture.componentInstance.selectionCount = 1;
        clipboard.set(sd, [file('x.txt')], 'copy');
        fixture.detectChanges();

        fixture.nativeElement.querySelector('[data-testid="clipboard-strip-clear"]').click();
        fixture.detectChanges();

        expect(clipboard.contents).toBeNull();
        expect(clipboardStatus()).toBeNull();
        expect(selection().textContent.trim()).toBe('1 selected');
        expect(status()).not.toBeNull();
    });

    // On a phone the shell puts the assistant at its end, so it is there with nothing selected or held.
    it('is drawn empty when asked, for what is projected at its end', () => {
        fixture.componentRef.setInput('shown', true);
        fixture.detectChanges();
        expect(status()).not.toBeNull();
        expect(selection()).toBeNull();
        expect(clipboardStatus()).toBeNull();
    });
});
