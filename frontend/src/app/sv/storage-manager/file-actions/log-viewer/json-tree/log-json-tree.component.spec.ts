import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TooltipModule } from 'primeng/tooltip';
import { LogJsonTreeComponent, TreePick } from './log-json-tree.component';

describe('LogJsonTreeComponent', () => {
    let fixture: ComponentFixture<LogJsonTreeComponent>;
    let picks: TreePick[];

    function show(value: unknown, openDepth = 1): HTMLElement {
        TestBed.configureTestingModule({ declarations: [LogJsonTreeComponent], imports: [TooltipModule] });
        fixture = TestBed.createComponent(LogJsonTreeComponent);
        picks = [];
        fixture.componentInstance.pick.subscribe((p: TreePick) => picks.push(p));
        fixture.componentRef.setInput('value', value);
        fixture.componentRef.setInput('openDepth', openDepth);
        fixture.detectChanges();
        return fixture.nativeElement;
    }

    it('folds nested objects below the open depth and unfolds them on a click', () => {
        const el = show({ status: '502', Event: { Request: { Method: 'POST' } } });

        expect(el.textContent).toContain('{1}');
        expect(el.textContent).not.toContain('POST');

        (el.querySelector('.tree-toggle') as HTMLElement).click();
        fixture.detectChanges();
        (el.querySelectorAll('.tree-toggle')[1] as HTMLElement).click();
        fixture.detectChanges();

        expect(el.textContent).toContain('POST');
    });

    // A branch's path was a new array per redraw, which rebuilt the levels below it and their folds.
    it('keeps deep branches unfolded across redraws', () => {
        const el = show({ a: { b: { c: { d: 'deep' } } } });
        for (let level = 0; level < 3; level++) {
            (el.querySelectorAll('.tree-toggle')[level] as HTMLElement).click();
            fixture.detectChanges();
        }
        expect(el.textContent).toContain('deep');

        fixture.detectChanges();
        fixture.detectChanges();

        expect(el.textContent).toContain('deep');
    });

    it('asks for a filter on a nested leaf with its whole path', () => {
        const el = show({ Event: { Request: { Method: 'POST' } } }, 3);

        (el.querySelector('[data-testid="log-viewer-exclude"]') as HTMLElement).click();

        expect(picks).toEqual([{ path: ['Event', 'Request', 'Method'], value: 'POST', op: 'neq' }]);
    });

    // The SQL compares JSON scalars as text: 5 as '5', and a missing value as null.
    it('hands a number on as its text and null as null', () => {
        const el = show({ n: 5, missing: null });
        const include = el.querySelectorAll('[data-testid="log-viewer-include"]');

        (include[0] as HTMLElement).click();
        (include[1] as HTMLElement).click();

        expect(picks.map(p => p.value)).toEqual(['5', null]);
    });
});
