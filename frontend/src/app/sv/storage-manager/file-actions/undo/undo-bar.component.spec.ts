import type { Mock } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ButtonModule } from 'primeng/button';
import { UndoBarComponent } from './undo-bar.component';
import { UndoService } from './undo.service';

describe('UndoBarComponent', () => {
    let fixture: ComponentFixture<UndoBarComponent>;
    let service: UndoService;
    let undone: Mock;

    beforeEach(() => {
        TestBed.configureTestingModule({
            declarations: [UndoBarComponent],
            imports: [ButtonModule],
            providers: [UndoService],
        });
        service = TestBed.inject(UndoService);
        fixture = TestBed.createComponent(UndoBarComponent);
        undone = vi.fn();
        service.offer({ message: 'Moved 3 items to photos', undo: undone });
        fixture.detectChanges();
    });

    afterEach(() => service.ngOnDestroy());

    const el = () => fixture.nativeElement as HTMLElement;

    it('says what happened, as a status', () => {
        const bar = el().querySelector('[data-testid="undo-bar"]');
        expect(bar.getAttribute('role')).toBe('status');
        expect(el().querySelector('[data-testid="undo-message"]').textContent).toBe('Moved 3 items to photos');
    });

    it('undoes on the button', () => {
        (el().querySelector('[data-testid="undo-action"]') as HTMLButtonElement).click();
        fixture.detectChanges();

        expect(undone).toHaveBeenCalledTimes(1);
        expect(el().querySelector('[data-testid="undo-bar"]')).toBeNull();
    });

    it('undoes on Ctrl+Z, but not while the focus is in a field', () => {
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
        expect(undone).not.toHaveBeenCalled();
        input.remove();

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));

        expect(undone).toHaveBeenCalledTimes(1);
    });
});
