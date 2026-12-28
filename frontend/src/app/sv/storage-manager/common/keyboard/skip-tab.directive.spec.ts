import { Component, ChangeDetectionStrategy } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SkipTabDirective } from './skip-tab.directive';

@Component({
    template: `<div appSkipTab><input type="checkbox"><button>b</button><a href="#">a</a><span tabindex="0">s</span></div>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
}

describe('SkipTabDirective', () => {
    it('takes every focusable descendant out of the Tab order', () => {
        TestBed.configureTestingModule({ declarations: [HostComponent, SkipTabDirective] });
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        const focusables = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('input, button, a, span');
        focusables.forEach(el => expect(el.tabIndex, el.tagName).toBe(-1));
    });
});
