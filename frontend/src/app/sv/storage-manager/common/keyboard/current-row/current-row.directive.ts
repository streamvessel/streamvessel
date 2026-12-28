import { AfterViewInit, Directive, DoCheck, ElementRef, HostListener, Input, NgZone, OnDestroy } from '@angular/core';
import { MessageService } from 'primeng/api';
import { CurrentRowHost } from './current-row-host';
import { CurrentRowModel } from './current-row-model';
import { revealDelta, visibleBand } from './reveal';
import { overlayOpen } from '../let-through';

let nextList = 0;

/** Frames to wait for a scrolled-to row to render before pointing at it or opening its menu. */
const RENDER_FRAMES = 5;

/** How long a landing keeps its row in view while the virtual scroller renders it. */
const REVEAL_MS = 300;

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock']);
const TYPEABLE = /^[\p{L}\p{N}.]$/u;

/** Row controls whose click is their own: a checkbox ticks, a ⋮ opens the menu, a toggler expands. */
const OWN_CLICK = '[data-no-row-action], button, a, input';

/**
 * Keyboard focus stays on the host's `<table>`; the current row is named by
 * `aria-activedescendant`, because the tables recycle row elements as they scroll.
 */
@Directive({
    selector: '[appCurrentRow]',
    standalone: false,
})
export class CurrentRowDirective<T extends object = object> implements DoCheck, AfterViewInit, OnDestroy {
    @Input({ alias: 'appCurrentRow', required: true }) host!: CurrentRowHost<T>;
    @Input() listRole: 'grid' | 'treegrid' = 'grid';
    @Input() listLabel = 'Files';

    readonly model = new CurrentRowModel();
    private readonly prefix = `row-${nextList++}`;
    private readonly domIds = new WeakMap<T, string>();
    private nextDomId = 0;
    private seen: readonly T[] | null = null;
    private table: HTMLTableElement | null = null;
    private frame = 0;
    private menuFrame = 0;
    private revealFrame = 0;
    private lastPointer = '';

    constructor(private el: ElementRef<HTMLElement>,
                private zone: NgZone,
                private messages: MessageService) {}

    ngAfterViewInit(): void {
        this.ensureTable();
        // Capture phase: row controls such as the Explorer view's ⋮ stop the click from bubbling.
        this.el.nativeElement.addEventListener('click', this.onClick, true);
        this.el.nativeElement.addEventListener('mousedown', this.onMouseDown, true);
        this.el.nativeElement.addEventListener('pointerdown', this.onPointerDown, true);
        this.zone.runOutsideAngular(() =>
            this.el.nativeElement.addEventListener('wheel', this.onWheel, { capture: true, passive: true }));
    }

    ngDoCheck(): void {
        this.ensureTable();
        const rows = this.host?.rows() ?? [];
        if (rows === this.seen) {
            return;
        }
        this.seen = rows;
        if (this.model.sync(rows.map(r => this.host.idOf(r)), rows.map(r => this.host.nameOf(r)))) {
            this.revealSoon();
        }
        this.markCurrent();
    }

    ngOnDestroy(): void {
        cancelAnimationFrame(this.frame);
        cancelAnimationFrame(this.menuFrame);
        cancelAnimationFrame(this.revealFrame);
        this.el.nativeElement.removeEventListener('click', this.onClick, true);
        this.el.nativeElement.removeEventListener('mousedown', this.onMouseDown, true);
        this.el.nativeElement.removeEventListener('pointerdown', this.onPointerDown, true);
        this.el.nativeElement.removeEventListener('wheel', this.onWheel, true);
    }

    domIdOf(row: T): string {
        let id = this.domIds.get(row);
        if (!id) {
            id = `${this.prefix}-${this.nextDomId++}`;
            this.domIds.set(row, id);
        }
        return id;
    }

    isCurrent(row: T): boolean {
        return this.model.current !== null && this.host.idOf(row) === this.model.current;
    }

    /** Makes the row with this id current once the rows hold it, as after a rename. */
    prefer(id: string): void {
        this.model.prefer(id);
        this.seen = null;
    }

    reset(): void {
        cancelAnimationFrame(this.revealFrame);
        this.model.reset();
        this.seen = null;
    }

    @HostListener('keydown', ['$event'])
    onKeydown(event: KeyboardEvent): void {
        // Any key in the list, a row control's or the scroller's own included, ends a landing.
        cancelAnimationFrame(this.revealFrame);
        const table = this.ensureTable();
        if (!table || event.target !== table || event.defaultPrevented || event.isComposing || event.keyCode === 229) {
            return;
        }
        if (overlayOpen(table.ownerDocument)) {
            return;
        }
        this.model.endPreference();
        cancelAnimationFrame(this.menuFrame);
        const shiftArrow = event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key);
        if (!shiftArrow) {
            this.model.endRun();
        }
        if (this.handle(event)) {
            event.preventDefault();
            event.stopPropagation();
        }
    }

    @HostListener('keyup', ['$event'])
    onKeyup(event: KeyboardEvent): void {
        if (event.key === 'Shift') {
            this.model.endRun();
        }
    }

    @HostListener('contextmenu', ['$event'])
    onContextMenu(event: MouseEvent): void {
        if (event.target === this.table) {
            event.preventDefault();
        }
    }

    @HostListener('focusin', ['$event'])
    onFocusIn(event: FocusEvent): void {
        const tr = this.rowOf(event.target);
        // A touch long press focuses the row's ⋮ on purpose (RowActionRevealDirective).
        if (tr && !tr.classList.contains('row-action-revealed')) {
            this.table.focus({ preventScroll: true });
        }
    }

    private readonly onClick = (event: MouseEvent): void => {
        cancelAnimationFrame(this.menuFrame);
        const tr = this.rowOf(event.target);
        if (!tr) {
            return;
        }
        const index = this.model.indexOf(tr.getAttribute('data-row-id') ?? '');
        const selecting = index >= 0 && this.selectsOnClick(event);
        const ranging = selecting && event.shiftKey;
        if (ranging) {
            this.host.replaceTicks(this.model.rangeTo(index).map(i => this.rowAt(i)));
        } else if (index >= 0) {
            this.model.endRun();
            this.model.moveTo(index);
            const row = this.currentRow();
            if (selecting && row) {
                if (event.ctrlKey || event.metaKey) {
                    this.toggle(row);
                } else {
                    this.host.replaceTicks([row]);
                }
            }
        }
        this.markCurrent();
        // Shift+click keeps focus where it was (onMouseDown), which may be another pane.
        if (document.activeElement === document.body || ranging) {
            this.table.focus({ preventScroll: true });
        }
    };

    /**
     * A click event need not say which pointer made it (older Safari's is a plain MouseEvent).
     * A press anywhere in the list, its scrollbar included, ends a landing still settling.
     */
    private readonly onPointerDown = (event: PointerEvent): void => {
        cancelAnimationFrame(this.revealFrame);
        this.lastPointer = event.pointerType;
    };

    /** The user scrolling decides where the list is; a landing still settling gives way. */
    private readonly onWheel = (): void => cancelAnimationFrame(this.revealFrame);

    /** Stops Shift+click from selecting the text between the two rows. */
    private readonly onMouseDown = (event: MouseEvent): void => {
        if (event.shiftKey && event.button === 0 && this.rowOf(event.target) && this.selectsOnClick(event)) {
            event.preventDefault();
        }
    };

    /**
     * A mouse click on a row selects it; a click on one of the row's own controls does not.
     * A touch or pen tap only moves the cursor, as before: the phone layout decides its own.
     */
    private selectsOnClick(event: MouseEvent): boolean {
        // The second click of a double-click opens; it must not undo a Ctrl+click's toggle.
        const pointer = (event as PointerEvent).pointerType || this.lastPointer;
        if (event.detail > 1 || pointer === 'touch' || pointer === 'pen') {
            return false;
        }
        return !(event.target instanceof Element && event.target.closest(OWN_CLICK));
    }

    private rowOf(target: EventTarget | null): HTMLElement | null {
        const table = this.ensureTable();
        const tr = target instanceof Element ? target.closest<HTMLElement>('tr[data-row-id]') : null;
        return table && tr && table.contains(tr) ? tr : null;
    }

    private handle(event: KeyboardEvent): boolean {
        // AltGr on Windows also sets ctrlKey and altKey.
        const altGr = event.getModifierState('AltGraph') && event.key.length === 1;
        if (event.metaKey || (event.ctrlKey && !altGr) || MODIFIERS.has(event.key)) {
            return false;
        }
        if (event.key.length !== 1) {
            this.model.endTyping();
        }
        const row = this.currentRow();
        switch (event.key) {
            case 'ArrowDown':
            case 'ArrowUp':
                if (event.altKey) {
                    return event.key === 'ArrowUp' && this.goUp();
                }
                this.step(event.key === 'ArrowDown' ? 1 : -1, event.shiftKey);
                return true;
            case 'PageDown':
                this.move(() => this.model.moveBy(this.pageSize()));
                return true;
            case 'PageUp':
                this.move(() => this.model.moveBy(-this.pageSize()));
                return true;
            case 'Home':
                this.move(() => this.model.moveTo(0));
                return true;
            case 'End':
                this.move(() => this.model.moveTo(this.model.count - 1));
                return true;
            case 'ArrowRight':
                return !!row && this.openBranch(row);
            case 'ArrowLeft':
                return !!row && this.closeBranch(row);
            case 'Enter':
                if (!row || event.altKey || event.shiftKey) {
                    return false;
                }
                this.enter(row);
                return true;
            case 'Backspace':
                return !event.altKey && !event.shiftKey && this.goUp();
            case 'Escape':
                if (!this.host.hasTicks()) {
                    return false;
                }
                this.host.clearTicks();
                return true;
            case 'F10':
                if (!event.shiftKey) {
                    return false;
                }
                this.openMenu();
                return true;
            case 'ContextMenu':
                this.openMenu();
                return true;
        }
        if ((event.altKey && !altGr) || event.key.length !== 1) {
            return false;
        }
        if (event.key === ' ' && !this.model.isTyping(Date.now())) {
            if (row) {
                this.toggle(row);
            }
            return true;
        }
        if (event.key !== ' ' && !TYPEABLE.test(event.key)) {
            return false;
        }
        if (this.model.type(event.key, Date.now())) {
            this.reveal();
            this.markCurrent();
        }
        return true;
    }

    private step(delta: number, shift: boolean): void {
        if (!shift) {
            this.move(() => this.model.moveBy(delta));
            return;
        }
        this.move(() => {
            const plan = this.model.extend(delta,
                i => this.host.isTicked(this.rowAt(i)),
                i => this.host.tickRefusal(this.rowAt(i)) === null);
            plan.untick.forEach(i => this.host.setTicked(this.rowAt(i), false));
            plan.tick.forEach(i => this.host.setTicked(this.rowAt(i), true));
            plan.restore.map(i => this.rowAt(i))
                .filter(row => !this.host.isTicked(row) && this.host.tickRefusal(row) === null)
                .forEach(row => this.host.setTicked(row, true));
        });
    }

    private move(change: () => void): void {
        change();
        this.reveal();
        this.markCurrent();
    }

    private toggle(row: T): void {
        const refusal = this.host.tickRefusal(row);
        if (refusal === null) {
            this.host.setTicked(row, !this.host.isTicked(row));
        } else if (refusal) {
            this.messages.add({ severity: 'info', summary: refusal });
        }
    }

    private enter(row: T): void {
        const tree = this.host.tree;
        if (tree?.isFolder(row)) {
            tree.setExpanded(row, !tree.isExpanded(row));
        } else {
            this.host.open(row);
        }
    }

    private goUp(): boolean {
        if (!this.host.up) {
            return false;
        }
        this.host.up();
        return true;
    }

    private openBranch(row: T): boolean {
        const tree = this.host.tree;
        if (!tree) {
            return false;
        }
        if (!tree.isFolder(row)) {
            return true;
        }
        if (!tree.isExpanded(row)) {
            tree.setExpanded(row, true);
            return true;
        }
        const next = this.rowAt(this.model.currentIndex + 1);
        if (next && tree.parentId(next) === this.host.idOf(row)) {
            this.move(() => this.model.moveBy(1));
        }
        return true;
    }

    private closeBranch(row: T): boolean {
        const tree = this.host.tree;
        if (!tree) {
            return false;
        }
        if (tree.isFolder(row) && tree.isExpanded(row)) {
            tree.setExpanded(row, false);
            return true;
        }
        const parent = tree.parentId(row);
        const index = parent === null ? -1 : this.model.indexOf(parent);
        if (index >= 0) {
            this.move(() => this.model.moveTo(index));
        }
        return true;
    }

    private openMenu(): void {
        const row = this.currentRow();
        this.reveal();
        cancelAnimationFrame(this.menuFrame);
        this.clickKebab(row, RENDER_FRAMES);
    }

    private clickKebab(row: T | null, framesLeft: number): void {
        const kebab = this.rowElement(row)?.querySelector<HTMLElement>('.row-kebab');
        if (kebab) {
            kebab.click();
        } else if (row && framesLeft > 0) {
            this.zone.runOutsideAngular(() => {
                this.menuFrame = requestAnimationFrame(() => this.clickKebab(row, framesLeft - 1));
            });
        }
    }

    private reveal(): void {
        const row = this.currentRow();
        const scrollIndex = this.model.currentIndex - this.host.frozenCount();
        const container = this.scroller();
        if (!row || scrollIndex < 0 || !container) {
            return;
        }
        const element = this.rowElement(row);
        if (!element) {
            this.host.scrollToIndex(scrollIndex);
            return;
        }
        const box = element.getBoundingClientRect();
        const delta = revealDelta({ top: box.top, bottom: box.bottom }, visibleBand(container));
        if (delta) {
            container.scrollTop += delta;
        }
    }

    /**
     * After the rows render: the cursor landed on a preferred row, which may be far down the
     * list. Kept in view each frame for REVEAL_MS, unless the user scrolls, presses or types.
     */
    private revealSoon(until = performance.now() + REVEAL_MS): void {
        cancelAnimationFrame(this.revealFrame);
        this.zone.runOutsideAngular(() => {
            this.revealFrame = requestAnimationFrame(now => {
                this.reveal();
                if (now < until) {
                    this.revealSoon(until);
                }
            });
        });
    }

    private pageSize(): number {
        const container = this.scroller();
        const height = this.rowElement(this.currentRow())?.offsetHeight ?? 0;
        if (!container || !height) {
            return 10;
        }
        return Math.max(1, Math.floor(container.clientHeight / height) - 1);
    }

    private scroller(): HTMLElement | null {
        return this.el.nativeElement.querySelector<HTMLElement>('.p-virtualscroller');
    }

    private markCurrent(): void {
        cancelAnimationFrame(this.frame);
        this.zone.runOutsideAngular(() => this.pointAtCurrent(RENDER_FRAMES));
    }

    private pointAtCurrent(framesLeft: number): void {
        this.frame = requestAnimationFrame(() => {
            const table = this.table;
            if (!table) {
                return;
            }
            const element = this.rowElement(this.currentRow());
            if (element) {
                table.setAttribute('aria-activedescendant', element.id);
                return;
            }
            table.removeAttribute('aria-activedescendant');
            if (this.currentRow() && framesLeft > 1) {
                this.pointAtCurrent(framesLeft - 1);
            }
        });
    }

    currentRow(): T | null {
        return this.rowAt(this.model.currentIndex);
    }

    private rowAt(index: number): T | null {
        return this.seen?.[index] ?? null;
    }

    private rowElement(row: T | null): HTMLElement | null {
        return row ? this.table?.querySelector<HTMLElement>(`#${this.domIdOf(row)}`) ?? null : null;
    }

    private ensureTable(): HTMLTableElement | null {
        if (this.table?.isConnected) {
            return this.table;
        }
        const table = this.el.nativeElement.querySelector('tbody')?.closest('table') ?? null;
        if (table) {
            table.setAttribute('role', this.listRole);
            table.setAttribute('aria-label', this.listLabel);
            table.setAttribute('aria-multiselectable', 'true');
            table.setAttribute('data-keyboard-list', '');
            table.tabIndex = 0;
        }
        this.table = table;
        return table;
    }
}
