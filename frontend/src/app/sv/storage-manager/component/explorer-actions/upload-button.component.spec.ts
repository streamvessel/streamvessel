import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { PopoverModule } from 'primeng/popover';
import { ButtonModule } from 'primeng/button';
import { Tooltip, TooltipModule } from 'primeng/tooltip';
import { By } from '@angular/platform-browser';
import { UploadButtonComponent } from './upload-button.component';
import { FileHandle } from '../../../common/directives/file-drop-area/dropped-files';

describe('UploadButtonComponent', () => {
    let fixture: ComponentFixture<UploadButtonComponent>;
    let component: UploadButtonComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            declarations: [UploadButtonComponent],
            imports: [PopoverModule, ButtonModule, TooltipModule],
            schemas: [NO_ERRORS_SCHEMA],
        }).compileComponents();
        fixture = TestBed.createComponent(UploadButtonComponent);
        component = fixture.componentInstance;
    });

    const innerButton = (): HTMLButtonElement => fixture.nativeElement.querySelector('[data-testid="explorer-upload-btn"] button');

    const ownTooltip = (): unknown => fixture.debugElement
        .query(By.css('[data-testid="explorer-upload-btn"]')).injector.get(Tooltip).content;

    const picked = [new FileHandle('', new File([], 'a.txt'))];

    // The toolbar greys this control rather than withholding it, so the flag has to
    // reach the real button. Its own tooltip stays put either way: .p-disabled kills the
    // pointer events that would open it, which is what leaves the floor to the wrapper's
    // reason rather than putting both on screen at one mouseenter.
    it('greys the real button when disabled', () => {
        component.disabled = true;
        fixture.detectChanges();

        expect(innerButton().disabled).toBe(true);
    });

    it('says what the control does', () => {
        fixture.detectChanges();

        expect(innerButton().disabled).toBe(false);
        expect(ownTooltip()).toBe('Add files to this folder');
    });

    it('closes its panel once files are picked', () => {
        fixture.detectChanges();
        const hide = vi.spyOn(component.panel, 'hide').mockImplementation(() => undefined);

        component.onFiles(picked);

        expect(hide).toHaveBeenCalled();
    });

    it('re-emits filesSelected when the inner uploader fires', () => {
        const seen: FileHandle[][] = [];
        component.filesSelected.subscribe(f => seen.push(f));
        component.onFiles(picked);
        expect(seen).toEqual([picked]);
    });
});
