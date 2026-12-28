import { Component, ElementRef, viewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ResizeEdgeDirective } from './resize-edge.directive';

@Component({
    template: `
        <div style="display: flex; width: 1000px; height: 400px">
            <div style="flex: 1"></div>
            <div #side style="flex: 0 0 300px; position: relative">
                <div #edge [appResizeEdge]="'left'" [target]="side" label="Resize" [min]="200" [max]="max"
                     (resizeStarted)="starts = starts + 1" (resized)="ended.push($event)" (resetSize)="resets = resets + 1"
                     style="position: absolute; left: 0; top: 0; bottom: 0; width: 6px"></div>
            </div>
        </div>
        <div style="display: flex; flex-direction: column">
            <textarea #box style="height: 40px; box-sizing: border-box"></textarea>
            <div #top [appResizeEdge]="'top'" [target]="box" label="Resize the box" [min]="30" (resized)="ended.push($event)"></div>
        </div>`,
    imports: [ResizeEdgeDirective],
})
class HostComponent {
    readonly edge = viewChild.required<ElementRef<HTMLElement>>('edge');
    readonly side = viewChild.required<ElementRef<HTMLElement>>('side');
    readonly top = viewChild.required<ElementRef<HTMLElement>>('top');
    readonly box = viewChild.required<ElementRef<HTMLElement>>('box');
    readonly max = () => 500;
    starts = 0;
    ended: number[] = [];
    resets = 0;
}

function pointer(target: Element, type: string, clientX: number, clientY = 0): void {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX, clientY, pointerId: 1 }));
}

describe('ResizeEdgeDirective', () => {
    let fixture: ComponentFixture<HostComponent>;
    let host: HostComponent;

    beforeEach(() => {
        fixture = TestBed.createComponent(HostComponent);
        host = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('is a named separator the keyboard reaches', () => {
        const edge = host.edge().nativeElement;
        expect(edge.getAttribute('role')).toBe('separator');
        expect(edge.getAttribute('tabindex')).toBe('0');
        expect(edge.getAttribute('aria-orientation')).toBe('vertical');
        expect(edge.getAttribute('aria-label')).toBe('Resize');
        expect(host.top().nativeElement.getAttribute('aria-orientation')).toBe('horizontal');
    });

    it('widens leftwards as the edge is dragged left, and reports where it ended', () => {
        const edge = host.edge().nativeElement;
        pointer(edge, 'pointerdown', 700);
        pointer(edge, 'pointermove', 650);
        expect(host.side().nativeElement.style.flexBasis).toBe('350px');
        pointer(edge, 'pointermove', 600);
        pointer(edge, 'pointerup', 600);

        expect(host.starts).toBe(1);
        expect(host.ended).toEqual([400]);
        expect(host.side().nativeElement.style.flexBasis).toBe('400px');
    });

    it('stays within its limits', () => {
        const edge = host.edge().nativeElement;
        pointer(edge, 'pointerdown', 700);
        pointer(edge, 'pointermove', 0);
        pointer(edge, 'pointerup', 0);
        pointer(edge, 'pointerdown', 700);
        pointer(edge, 'pointermove', 1000);
        pointer(edge, 'pointerup', 1000);

        expect(host.ended).toEqual([500, 200]);
    });

    it('does not jump to its minimum when taken below it', () => {
        const box = host.box().nativeElement;
        box.style.height = '20px';
        const top = host.top().nativeElement;
        pointer(top, 'pointerdown', 0, 300);
        pointer(top, 'pointermove', 0, 299);
        expect(box.style.height).toBe('21px');
        pointer(top, 'pointermove', 0, 310);
        pointer(top, 'pointerup', 0, 310);
        expect(host.ended).toEqual([20]);
    });

    it('stops following the pointer once it is let go', () => {
        const edge = host.edge().nativeElement;
        pointer(edge, 'pointerdown', 700);
        pointer(edge, 'pointermove', 690);
        pointer(edge, 'pointerup', 690);
        pointer(edge, 'pointermove', 500);

        expect(host.side().nativeElement.style.flexBasis).toBe('310px');
        expect(host.ended).toEqual([310]);
    });

    it('changes and reports nothing on a click that does not move', () => {
        const edge = host.edge().nativeElement;
        pointer(edge, 'pointerdown', 700);
        pointer(edge, 'pointerup', 700);

        expect(host.starts).toBe(0);
        expect(host.ended).toEqual([]);
        expect(host.side().nativeElement.style.flexBasis).toBe('300px');
    });

    it('moves with the arrow keys, growing towards its edge', () => {
        const edge = host.edge().nativeElement;
        edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));

        expect(host.ended).toEqual([316, 300]);
    });

    it('grows a top edge upwards', () => {
        const top = host.top().nativeElement;
        top.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));

        expect(host.box().nativeElement.style.height).toBe('56px');
        expect(host.ended).toEqual([56]);
    });

    it('asks for the default size on a double-click', () => {
        host.edge().nativeElement.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

        expect(host.resets).toBe(1);
    });
});
