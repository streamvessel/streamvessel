import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NearViewportDirective } from './near-viewport.directive';

class FakeObserver {
    static last: FakeObserver;
    readonly observed: Element[] = [];
    disconnected = false;

    constructor(readonly callback: IntersectionObserverCallback, readonly options: IntersectionObserverInit) {
        FakeObserver.last = this;
    }

    observe(target: Element): void { this.observed.push(target); }
    unobserve(target: Element): void { this.observed.splice(this.observed.indexOf(target), 1); }
    disconnect(): void { this.disconnected = true; }

    report(isIntersecting: boolean): void {
        this.callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
}

@Component({
    imports: [NearViewportDirective],
    template: '<div (appNearViewport)="near = near + 1" [recheck]="count()"></div>',
})
class HostComponent {
    near = 0;
    readonly count = signal(0);
}

describe('NearViewportDirective', () => {
    beforeEach(() => {
        vi.stubGlobal('IntersectionObserver', FakeObserver);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('emits when its element comes near, and not when it leaves', () => {
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();

        expect(FakeObserver.last.options.rootMargin).toBe('0px 0px 600px 0px');
        FakeObserver.last.report(true);
        FakeObserver.last.report(false);

        expect(fixture.componentInstance.near).toBe(1);
    });

    it('observes afresh when asked to recheck, so an element still in view is reported again', () => {
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        const element = fixture.nativeElement.querySelector('div');
        const observed = vi.spyOn(FakeObserver.last, 'observe');

        fixture.componentInstance.count.set(1);
        fixture.detectChanges();

        expect(observed).toHaveBeenCalledWith(element);
        expect(FakeObserver.last.observed).toEqual([element]);
    });

    it('stops observing when it is destroyed', () => {
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();

        fixture.destroy();

        expect(FakeObserver.last.disconnected).toBe(true);
    });
});
