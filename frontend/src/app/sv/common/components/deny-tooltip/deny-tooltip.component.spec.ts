import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ButtonModule } from 'primeng/button';
import { Tooltip, TooltipModule } from 'primeng/tooltip';
import { DenyTooltipComponent } from './deny-tooltip.component';

@Component({
    standalone: false,
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        <app-deny-tooltip [reason]="reason">
            <p-button label="Upload" [disabled]="true"></p-button>
        </app-deny-tooltip>`,
})
class HostComponent {
    reason = 'Read-only access to invoices/';
}

describe('DenyTooltipComponent', () => {
    let fixture: ComponentFixture<HostComponent>;

    const tooltip = () => fixture.debugElement.query(By.directive(Tooltip));

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            declarations: [DenyTooltipComponent, HostComponent],
            imports: [ButtonModule, TooltipModule],
        }).compileComponents();
        fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
    });

    it('puts the tooltip on a host that is not inside the disabled subtree', () => {
        const host: HTMLElement = fixture.nativeElement.querySelector('[data-testid="deny-tooltip"]');
        expect(host, 'wrapper must render').not.toBeNull();
        expect(tooltip().nativeElement, 'the wrapper itself must carry the tooltip, not a descendant of it').toBe(host);
        expect(host.closest('.p-disabled'), 'wrapper must sit OUTSIDE .p-disabled, or pointer-events:none kills hover').toBeNull();
        // PrimeNG 21 marks a disabled button with the attribute; .p-disabled is on other controls.
        expect(host.querySelector('.p-disabled, :disabled'), 'the disabled control is inside the wrapper').not.toBeNull();
    });

    it('shows the reason as the tooltip text', () => {
        expect(tooltip().injector.get(Tooltip).content).toBe('Read-only access to invoices/');
    });

    it('renders nothing extra when there is no reason', () => {
        fixture.componentInstance.reason = '';
        fixture.detectChanges();
        const host: HTMLElement = fixture.nativeElement.querySelector('[data-testid="deny-tooltip"]');
        expect(host.getAttribute('data-deny')).toBeNull();
        expect(tooltip().injector.get(Tooltip).disabled, 'an enabled control must not pop an empty tooltip on hover').toBe(true);
    });

    it('gives the deny reason to screen readers, not just on hover', () => {
        const host: HTMLElement = fixture.nativeElement.querySelector('[data-testid="deny-tooltip"]');
        const srText = host.querySelector('.p-sr-only');
        expect(srText, 'a hidden reason must exist for non-hover, non-mouse users').not.toBeNull();
        expect(srText?.textContent).toBe('Read-only access to invoices/');

        fixture.componentInstance.reason = '';
        fixture.detectChanges();
        expect(host.querySelector('.p-sr-only'), 'no reason means nothing to announce').toBeNull();
    });
});
