import { Scroller } from 'primeng/scroller';

// PrimeNG 21's virtual scroller lays out its rows on a 1 ms timer after it (re)initialises;
// 17 did it at once. The specs read rows right after detectChanges(), so here the layout
// runs at the end of the scroller's own view check instead: after its view has taken the
// new height, as the timer's would, but within the same detectChanges(). Real timing is
// the e2e suites' to check.
interface ScrollerLayout {
    _disabled: boolean;
    layoutPending?: boolean;
    bindResizeListener(): void;
    setSpacerSize(): void;
    setSize(): void;
    calculateOptions(): void;
    calculateAutoSize(): void;
    onAfterViewChecked(): void;
    cd: { detectChanges(): void };
}
const scroller = Scroller.prototype as unknown as ScrollerLayout & { init(this: ScrollerLayout): void };
const afterViewChecked = scroller.onAfterViewChecked;
scroller.init = function (this: ScrollerLayout) {
    if (!this._disabled) {
        this.bindResizeListener();
        this.layoutPending = true;
    }
};
scroller.onAfterViewChecked = function (this: ScrollerLayout) {
    afterViewChecked.call(this);
    if (this.layoutPending) {
        this.layoutPending = false;
        this.setSpacerSize();
        this.setSize();
        this.calculateOptions();
        this.calculateAutoSize();
        this.cd.detectChanges();
    }
};
