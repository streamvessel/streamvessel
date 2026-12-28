import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { RadioButtonModule } from 'primeng/radiobutton';
import { ClipboardPasteExecutorService } from '../../file-actions/clipboard/clipboard-paste-executor.service';
import { ExplorerItem } from '../explorer-item';
import { PaneTransferDialogComponent } from './pane-transfer-dialog.component';
import { PaneTransferRequest, PaneTransferService } from './pane-transfer.service';
import { spyObj } from '../../../../../testing/spy-obj';

const SOURCE = { connectionId: 'c', rootId: 'b' } as any;
const OTHER = { connectionId: 'c', rootId: 'b2' } as any;
const file = (name: string): ExplorerItem => ({ id: `a/${name}`, parentId: 'a/', displayPath: `a/${name}`, name, isFolder: false, extension: '' });

function request(overrides: Partial<PaneTransferRequest> = {}): PaneTransferRequest {
    return {
        action: 'copy',
        source: SOURCE,
        items: [file('report.pdf')],
        choices: [
            { paneId: 'p2', destination: { storageDescriptor: OTHER, prefix: 'x/', level: undefined, readOnlyReason: '', label: 'Work S3 · b2/x/' },
                refusal: null },
            { paneId: 'p3', destination: { storageDescriptor: OTHER, prefix: 'y/', level: 'READ', readOnlyReason: '', label: 'Work S3 · b2/y/' },
                refusal: 'You have read only access to this folder' },
            { paneId: 'p4', destination: { storageDescriptor: SOURCE, prefix: 'z/', level: undefined, readOnlyReason: '', label: 'Work S3 · b/z/' },
                refusal: null },
        ],
        preselected: 'p4',
        ...overrides,
    };
}

describe('PaneTransferDialogComponent', () => {
    let fixture: ComponentFixture<PaneTransferDialogComponent>;
    let transfers: PaneTransferService;
    let executor: MockedObject<ClipboardPasteExecutorService>;

    const body = () => document.querySelector('[data-testid="pane-transfer"]') as HTMLElement;
    const radio = (paneId: string) => body().querySelector(`#pane-transfer-${paneId}`) as HTMLInputElement;
    const title = () => document.querySelector('.pane-transfer .p-dialog-title')?.textContent.trim();

    async function open(r: PaneTransferRequest): Promise<void> {
        transfers.open(r);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    }

    beforeEach(() => {
        executor = spyObj<ClipboardPasteExecutorService>('ClipboardPasteExecutorService', ['transfer']);
        executor.transfer.mockResolvedValue();
        TestBed.configureTestingModule({
            declarations: [PaneTransferDialogComponent],
            imports: [DialogModule, RadioButtonModule, ButtonModule, FormsModule, NoopAnimationsModule],
            providers: [{ provide: ClipboardPasteExecutorService, useValue: executor }],
        });
        fixture = TestBed.createComponent(PaneTransferDialogComponent);
        transfers = TestBed.inject(PaneTransferService);
        fixture.detectChanges();
    });

    afterEach(async () => {
        transfers.close();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.destroy();
    });

    it('names one item, or counts several', async () => {
        await open(request());
        expect(title()).toBe('Copy report.pdf');
        transfers.close();
        fixture.detectChanges();
        await fixture.whenStable();

        await open(request({ action: 'move', items: [file('a'), file('b'), file('c')] }));
        expect(title()).toBe('Move 3 items');
        expect((document.querySelector('[data-testid="pane-transfer-confirm"]') as HTMLElement).textContent.trim())
            .toBe('Move');
    });

    it('lists each pane by its label, with the preselected one checked', async () => {
        await open(request());
        expect(body().textContent).toContain('Work S3 · b2/x/');
        expect(body().textContent).toContain('Work S3 · b/z/');
        expect(radio('p4').checked).toBe(true);
        expect(radio('p2').checked).toBe(false);
    });

    it('shows a refused pane disabled, with why', async () => {
        await open(request());
        expect(radio('p3').disabled).toBe(true);
        expect(body().textContent).toContain('You have read only access to this folder');
    });

    it('copies to the chosen pane\'s folder, then closes', async () => {
        await open(request());
        (body().querySelector('label[for="pane-transfer-p2"]') as HTMLElement).click();
        fixture.detectChanges();
        (document.querySelector('[data-testid="pane-transfer-confirm"]') as HTMLElement).click();

        expect(executor.transfer).toHaveBeenCalledTimes(1);

        expect(executor.transfer).toHaveBeenCalledWith({ storageDescriptor: SOURCE, items: [file('report.pdf')], action: 'copy' }, { storageDescriptor: OTHER, prefix: 'x/' });
        expect(transfers.request()).toBeNull();
    });

    it('confirms with Enter on the list of panes', async () => {
        await open(request({ action: 'move' }));
        radio('p4').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

        expect(executor.transfer).toHaveBeenCalledTimes(1);

        expect(executor.transfer).toHaveBeenCalledWith({ storageDescriptor: SOURCE, items: [file('report.pdf')], action: 'move' }, { storageDescriptor: SOURCE, prefix: 'z/' });
        expect(transfers.request()).toBeNull();
    });

    it('does not transfer into a refused pane, even with Enter', async () => {
        await open(request({ preselected: 'p3' }));
        expect((document.querySelector('[data-testid="pane-transfer-confirm"]') as HTMLButtonElement).disabled).toBe(true);
        radio('p3').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

        expect(executor.transfer).not.toHaveBeenCalled();
        expect(transfers.request()).not.toBeNull();
    });

    it('cancels without transferring anything', async () => {
        await open(request());
        (document.querySelector('[data-testid="pane-transfer-cancel"]') as HTMLElement).click();

        expect(executor.transfer).not.toHaveBeenCalled();
        expect(transfers.request()).toBeNull();
    });

    it('does not stay open when the explorer goes away', async () => {
        await open(request());
        fixture.componentInstance.ngOnDestroy();
        expect(transfers.request()).toBeNull();
    });
});
