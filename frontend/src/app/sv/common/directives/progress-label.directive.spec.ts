import { Component, ChangeDetectionStrategy } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ProgressBarModule } from 'primeng/progressbar';
import { ProgressLabelDirective } from './progress-label.directive';

@Component({
    template: `<p-progressBar [value]="40" [appProgressLabel]="label"></p-progressBar>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
    label = 'Uploading a.txt';
}

describe('ProgressLabelDirective', () => {
    // PrimeNG's bar has a role and values but no name.
    it('names the progress bar, and follows a new name', () => {
        TestBed.configureTestingModule({
            imports: [ProgressBarModule],
            declarations: [HostComponent, ProgressLabelDirective],
        });
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        const bar = (fixture.nativeElement as HTMLElement).querySelector('[role="progressbar"]')!;
        expect(bar.getAttribute('aria-label')).toBe('Uploading a.txt');

        fixture.componentInstance.label = 'Uploading b.txt';
        fixture.detectChanges();
        expect(bar.getAttribute('aria-label')).toBe('Uploading b.txt');
    });
});
