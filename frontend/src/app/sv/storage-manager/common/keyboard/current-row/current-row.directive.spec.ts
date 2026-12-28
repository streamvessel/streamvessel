import type { MockedObject } from 'vitest';
import { Component, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MessageService } from 'primeng/api';
import { CurrentRowDirective } from './current-row.directive';
import { CurrentRowHost } from './current-row-host';
import { sendFocusEventsWhileUnfocused } from '../testing/focus-events';
import { spyObj } from '../../../../../../testing/spy-obj';

interface Row {
    id: string;
    name: string;
    folder?: boolean;
    expanded?: boolean;
    parent?: string;
}

const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

@Component({
    template: `
        <div [appCurrentRow]="host" [listRole]="role">
            <div class="p-virtualscroller" style="height: 100px; overflow: auto">
                <table>
                    <thead><tr><th><button class="sort">Name</button></th></tr></thead>
                    <tbody>
                        <tr *ngFor="let r of list" style="height: 20px"
                            [attr.id]="cursor?.domIdOf(r)" [attr.data-row-id]="r.id"
                            [class.is-current]="cursor?.isCurrent(r)">
                            <td><input type="checkbox" class="tick"></td>
                            <td><button class="toggler">▸</button>{{ r.name }}</td>
                            <td><button class="row-kebab" tabindex="-1" (click)="menuFor = r.id; $event.stopPropagation()">⋮</button></td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
    @ViewChild(CurrentRowDirective, { static: true })
    cursor!: CurrentRowDirective<Row>;
    role: 'grid' | 'treegrid' = 'grid';
    list: Row[] = [
        { id: 'a', name: 'alpha' },
        { id: 'b', name: 'beta' },
        { id: 'c', name: 'gamma' },
    ];
    ticked = new Set<string>();
    menuFor = '';
    refusals = new Map<string, string>();
    host: CurrentRowHost<Row> = {
        rows: () => this.list,
        idOf: r => r.id,
        nameOf: r => r.name,
        frozenCount: () => 0,
        isTicked: r => this.ticked.has(r.id),
        tickRefusal: r => this.refusals.get(r.id) ?? null,
        setTicked: (r, on) => on ? this.ticked.add(r.id) : this.ticked.delete(r.id),
        hasTicks: () => this.ticked.size > 0,
        replaceTicks: rows => {
            this.ticked.clear();
            rows.filter(r => this.refusals.get(r.id) === undefined).forEach(r => this.ticked.add(r.id));
        },
        clearTicks: () => this.ticked.clear(),
        open: vi.fn(),
        up: vi.fn(),
        scrollToIndex: vi.fn(),
    };
}

describe('CurrentRowDirective', () => {
    let fixture: ComponentFixture<HostComponent>;
    let host: HostComponent;
    let table: HTMLTableElement;
    let messages: MockedObject<MessageService>;

    function press(key: string, init: KeyboardEventInit = {}, target: Element = table): KeyboardEvent {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
        target.dispatchEvent(event);
        fixture.detectChanges();
        return event;
    }

    function currentId(): string | null {
        return table.querySelector('tr.is-current')?.getAttribute('data-row-id') ?? null;
    }

    beforeEach(() => {
        sendFocusEventsWhileUnfocused();
        messages = spyObj<MessageService>('MessageService', ['add']);
        TestBed.configureTestingModule({
            declarations: [HostComponent, CurrentRowDirective],
            providers: [{ provide: MessageService, useValue: messages }],
        });
        fixture = TestBed.createComponent(HostComponent);
        host = fixture.componentInstance;
        document.body.appendChild(fixture.nativeElement);
        fixture.detectChanges();
        table = fixture.nativeElement.querySelector('table');
        table.focus();
    });

    afterEach(() => (fixture.nativeElement as HTMLElement).remove());

    it('names the current row', () => {
        expect(host.cursor.currentRow()?.id).toBe('a');
        press('ArrowDown');
        expect(host.cursor.currentRow()?.id).toBe('b');
    });

    it('leaves the command keys to the explorer', () => {
        const keys: KeyboardEventInit[] = [
            { key: 'F2' }, { key: 'Delete' }, { key: 'Enter', altKey: true },
            { key: 'n', code: 'KeyN', altKey: true }, { key: '/' },
            { key: 'Backspace', metaKey: true },
        ];
        for (const init of keys) {
            expect(press(init.key!, init).defaultPrevented, JSON.stringify(init)).toBe(false);
        }
        expect(currentId()).toBe('a');
        expect(host.host.open).not.toHaveBeenCalled();
    });

    it('makes the table the one focusable grid', () => {
        expect(table.getAttribute('role')).toBe('grid');
        expect(table.tabIndex).toBe(0);
        expect(table.hasAttribute('data-keyboard-list')).toBe(true);
    });

    it('starts on the first row and points aria-activedescendant at it', async () => {
        expect(currentId()).toBe('a');
        await nextFrame();
        expect(table.getAttribute('aria-activedescendant')).toBe(table.querySelector('tr[data-row-id="a"]')!.id);
    });

    it('moves with the arrows, Home and End, and stops the browser default', async () => {
        const down = press('ArrowDown');
        expect(currentId()).toBe('b');
        expect(down.defaultPrevented).toBe(true);
        press('End');
        expect(currentId()).toBe('c');
        press('Home');
        expect(currentId()).toBe('a');
        press('ArrowUp');
        expect(currentId()).toBe('a');
        press('ArrowDown');
        await nextFrame();
        expect(table.getAttribute('aria-activedescendant')).toBe(table.querySelector('tr[data-row-id="b"]')!.id);
    });

    it('ignores keys aimed at a control inside the table', () => {
        const event = press('ArrowDown', {}, table.querySelector('button.sort')!);
        expect(currentId()).toBe('a');
        expect(event.defaultPrevented).toBe(false);
    });

    it('leaves Ctrl and Cmd keys alone', () => {
        const event = press('a', { ctrlKey: true });
        expect(event.defaultPrevented).toBe(false);
        expect(press('ArrowDown', { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(press('ArrowDown', { metaKey: true }).defaultPrevented).toBe(false);
        expect(currentId()).toBe('a');
    });

    it('ignores keys while an input method is composing', () => {
        const event = press('ArrowDown', { keyCode: 229 } as KeyboardEventInit);
        expect(currentId()).toBe('a');
        expect(event.defaultPrevented).toBe(false);
    });

    it('moves a page at a time with Page Down and Page Up', () => {
        host.list = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, name: `row ${i}` }));
        fixture.detectChanges();
        const scroller = fixture.nativeElement.querySelector('.p-virtualscroller') as HTMLElement;
        const rowHeight = table.querySelector<HTMLElement>('tr[data-row-id="r0"]')!.offsetHeight;
        const page = Math.floor(scroller.clientHeight / rowHeight) - 1;
        expect(page).toBeGreaterThan(1);
        expect(press('PageDown').defaultPrevented).toBe(true);
        expect(currentId()).toBe(`r${page}`);
        press('PageDown');
        expect(currentId()).toBe(`r${2 * page}`);
        press('PageUp');
        expect(currentId()).toBe(`r${page}`);
    });

    it('asks the host to scroll to a row that is not rendered', () => {
        table.querySelector('tr[data-row-id="c"]')!.id = 'recycled';
        press('End');
        expect(currentId()).toBe('c');
        expect(host.host.scrollToIndex).toHaveBeenCalledWith(2);
    });

    it('ticks and unticks with Space', () => {
        press(' ');
        expect(host.ticked.has('a')).toBe(true);
        press(' ');
        expect(host.ticked.has('a')).toBe(false);
    });

    it('explains a refused tick, or stays silent when told to', () => {
        host.refusals.set('a', 'Already selected with its folder');
        press(' ');
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Already selected with its folder' }));
        host.refusals.set('a', '');
        messages.add.mockClear();
        press(' ');
        expect(messages.add).not.toHaveBeenCalled();
        expect(host.ticked.size).toBe(0);
    });

    it('ticks with Shift+arrow and unticks going back', () => {
        press('ArrowDown', { shiftKey: true });
        press('ArrowDown', { shiftKey: true });
        expect([...host.ticked].sort()).toEqual(['a', 'b', 'c']);
        press('ArrowUp', { shiftKey: true });
        expect([...host.ticked].sort()).toEqual(['a', 'b']);
    });

    it('starts a fresh Shift run after Shift is released', () => {
        press('ArrowDown', { shiftKey: true });
        press('ArrowDown', { shiftKey: true });
        table.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
        press('Shift', { shiftKey: true });
        press('ArrowUp', { shiftKey: true });
        expect(currentId()).toBe('b');
        expect([...host.ticked].sort()).toEqual(['a', 'b', 'c']);
    });

    it('clears ticks with Escape without letting the key reach the page', () => {
        const outer = vi.fn();
        document.addEventListener('keydown', outer);
        host.ticked.add('b');
        press('Escape');
        expect(host.ticked.size).toBe(0);
        expect(outer).not.toHaveBeenCalled();
        const passed = press('Escape');
        expect(passed.defaultPrevented).toBe(false);
        expect(outer).toHaveBeenCalled();
        document.removeEventListener('keydown', outer);
    });

    // PrimeNG moves the focus into a dialog only once its enter animation ends, so a key pressed
    // as the viewer window opens still lands on the table behind its mask.
    it('leaves every key to a modal that is opening over the list', () => {
        const outer = vi.fn();
        document.addEventListener('keydown', outer);
        const mask = document.createElement('div');
        mask.className = 'p-dialog-mask p-overlay-mask';
        document.body.appendChild(mask);
        host.ticked.add('b');
        try {
            expect(press('Escape').defaultPrevented).toBe(false);
            expect(press('ArrowDown').defaultPrevented).toBe(false);
            expect(host.ticked.size).toBe(1);
            expect(currentId()).toBe('a');
            expect(outer).toHaveBeenCalledTimes(2);
        }
        finally {
            mask.remove();
            document.removeEventListener('keydown', outer);
        }
    });

    it('opens the current row with Enter and goes up with Backspace and Alt+Up', () => {
        press('ArrowDown');
        press('Enter');
        expect(host.host.open).toHaveBeenCalledWith(host.list[1]);
        press('Backspace');
        press('ArrowUp', { altKey: true });
        expect(host.host.up).toHaveBeenCalledTimes(2);
    });

    it('jumps to a row by typing the start of its name', () => {
        press('g');
        expect(currentId()).toBe('c');
    });

    it('treats Space as part of a name while one is being typed', () => {
        host.list = [{ id: 'a', name: 'my doc' }, { id: 'b', name: 'my' }, { id: 'c', name: 'my docs' }];
        fixture.detectChanges();
        press('m');
        press('y');
        press(' ');
        press('d');
        expect(host.ticked.size).toBe(0);
        expect(currentId()).toBe('c');
    });

    it('keeps the typed text when Shift alone is pressed for a capital', () => {
        host.list = [{ id: 'a', name: 'Q4 Plan' }, { id: 'b', name: 'Report' }, { id: 'c', name: 'Q4 Report' }];
        fixture.detectChanges();
        for (const [key, init] of [['q', {}], ['4', {}], [' ', {}], ['Shift', { shiftKey: true }], ['R', { shiftKey: true }]] as const) {
            press(key, init);
        }
        expect(currentId()).toBe('c');
        expect(host.ticked.size).toBe(0);
    });

    it('jumps on letters of any script, digits and dots, and lets other characters through', () => {
        host.list = [{ id: 'a', name: 'alpha' }, { id: 'b', name: '.env' }, { id: 'c', name: 'ящик' }, { id: 'd', name: '-dash' }];
        fixture.detectChanges();
        press('я');
        expect(currentId()).toBe('c');
        press('Escape');
        const dash = press('-');
        expect(dash.defaultPrevented).toBe(false);
        expect(currentId()).toBe('c');
    });

    it('types with AltGr, which arrives as Ctrl+Alt', () => {
        host.list = [{ id: 'a', name: 'alpha' }, { id: 'b', name: 'łódź' }];
        fixture.detectChanges();
        const event = press('ł', { ctrlKey: true, altKey: true, modifierAltGraph: true });
        expect(event.defaultPrevented).toBe(true);
        expect(currentId()).toBe('b');
    });

    it('leaves a real Ctrl+Alt+letter alone', () => {
        const event = press('g', { ctrlKey: true, altKey: true });
        expect(event.defaultPrevented).toBe(false);
        expect(currentId()).toBe('a');
    });

    it('opens the item menu with Shift+F10 or the Menu key', () => {
        press('ArrowDown');
        press('F10', { shiftKey: true });
        expect(host.menuFor).toBe('b');
        host.menuFor = '';
        press('ContextMenu');
        expect(host.menuFor).toBe('b');
    });

    it('opens the item menu once a scrolled-away current row renders', async () => {
        press('End');
        const row = table.querySelector<HTMLElement>('tr[data-row-id="c"]')!;
        row.id = 'recycled';
        expect(press('ContextMenu').defaultPrevented).toBe(true);
        expect(host.host.scrollToIndex).toHaveBeenCalledWith(2);
        expect(host.menuFor).toBe('');
        row.id = host.cursor.domIdOf(host.list[2]);
        await nextFrame();
        expect(host.menuFor).toBe('c');
    });

    it('drops a waiting item menu when another key moves on first', async () => {
        press('ArrowDown');
        const row = table.querySelector<HTMLElement>('tr[data-row-id="b"]')!;
        const domId = row.id;
        row.id = 'recycled';
        press('F10', { shiftKey: true });
        press('ArrowDown');
        row.id = domId;
        await nextFrame();
        expect(host.menuFor).toBe('');
    });

    it('drops a waiting item menu when a row is clicked first', async () => {
        press('ArrowDown');
        const row = table.querySelector<HTMLElement>('tr[data-row-id="b"]')!;
        const domId = row.id;
        row.id = 'recycled';
        press('ContextMenu');
        table.querySelector<HTMLElement>('tr[data-row-id="c"] .toggler')!.click();
        row.id = domId;
        await nextFrame();
        expect(host.menuFor).toBe('');
    });

    it('keeps the browser menu off the list itself', () => {
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        table.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
    });

    it('does not open a menu for a row that renders after the list is gone', async () => {
        press('End');
        const row = table.querySelector<HTMLElement>('tr[data-row-id="c"]')!;
        const kebab = row.querySelector<HTMLButtonElement>('.row-kebab')!;
        const clicked = vi.fn();
        kebab.addEventListener('click', clicked);
        const domId = row.id;
        row.id = 'recycled';
        press('ContextMenu');
        fixture.destroy();
        row.id = domId;
        for (let i = 0; i < 6; i++) {
            await nextFrame();
        }
        expect(clicked).not.toHaveBeenCalled();
    });

    it('keeps the same item current when the rows are re-sorted', () => {
        press('ArrowDown');
        host.list = [...host.list].reverse();
        fixture.detectChanges();
        expect(currentId()).toBe('b');
    });

    it('moves to the row the host prefers once it is listed', () => {
        press('ArrowDown');
        host.cursor.prefer('z');
        host.list = [host.list[0], host.list[2], { id: 'z', name: 'zeta' }];
        fixture.detectChanges();
        expect(currentId()).toBe('z');
    });

    it('starts from the first row after reset', () => {
        press('End');
        host.cursor.reset();
        host.list = [{ id: 'x', name: 'x' }, { id: 'y', name: 'y' }];
        fixture.detectChanges();
        expect(currentId()).toBe('x');
    });

    it('makes a clicked row current and takes focus back from its checkbox', () => {
        const checkbox = table.querySelector<HTMLInputElement>('tr[data-row-id="c"] input.tick')!;
        checkbox.focus();
        checkbox.click();
        fixture.detectChanges();
        expect(currentId()).toBe('c');
        expect(document.activeElement).toBe(table);
    });

    it('takes focus back from the menu button after its click has opened the menu', () => {
        const kebab = table.querySelector<HTMLButtonElement>('tr[data-row-id="b"] .row-kebab')!;
        kebab.focus();
        kebab.click();
        fixture.detectChanges();
        expect(host.menuFor).toBe('b');
        expect(currentId()).toBe('b');
        expect(document.activeElement).toBe(table);
    });

    it('hears a click on a menu button that stops propagation', () => {
        (document.activeElement as HTMLElement).blur();
        table.querySelector<HTMLButtonElement>('tr[data-row-id="c"] .row-kebab')!.click();
        fixture.detectChanges();
        expect(host.menuFor).toBe('c');
        expect(currentId()).toBe('c');
        expect(document.activeElement).toBe(table);
    });

    it('takes focus back when a menu returns it to a row control', () => {
        table.querySelector<HTMLButtonElement>('tr[data-row-id="b"] .row-kebab')!.focus();
        expect(document.activeElement).toBe(table);
        press('ArrowDown');
        expect(currentId()).toBe('b');
    });

    it('lets a touch long press keep focus on the menu button it revealed', () => {
        const row = table.querySelector<HTMLElement>('tr[data-row-id="b"]')!;
        const kebab = row.querySelector<HTMLButtonElement>('.row-kebab')!;
        row.classList.add('row-action-revealed');
        kebab.focus();
        expect(document.activeElement).toBe(kebab);
    });

    it('lets a header control keep focus', () => {
        const sort = table.querySelector<HTMLButtonElement>('button.sort')!;
        sort.focus();
        expect(document.activeElement).toBe(sort);
    });

    it('takes focus back from any other control in a row', () => {
        const toggler = table.querySelector<HTMLButtonElement>('tr[data-row-id="c"] .toggler')!;
        toggler.focus();
        toggler.click();
        fixture.detectChanges();
        expect(document.activeElement).toBe(table);
    });

    describe('selecting with the mouse', () => {
        function clickRow(id: string, init: MouseEventInit = {}, pointerType = 'mouse'): MouseEvent {
            const cell = table.querySelector<HTMLElement>(`tr[data-row-id="${id}"] td:nth-child(2)`)!;
            const event = new PointerEvent('click', { bubbles: true, cancelable: true, pointerType, ...init });
            cell.dispatchEvent(event);
            fixture.detectChanges();
            return event;
        }

        function ticked(): string[] {
            return [...host.ticked].sort();
        }

        it('selects only the clicked row and makes it current', () => {
            host.ticked.add('a');
            clickRow('b');
            expect(ticked()).toEqual(['b']);
            expect(currentId()).toBe('b');
        });

        it('toggles a row with Ctrl+click or Cmd+click, keeping the rest', () => {
            clickRow('a');
            clickRow('c', { ctrlKey: true });
            expect(ticked()).toEqual(['a', 'c']);
            clickRow('a', { metaKey: true });
            expect(ticked()).toEqual(['c']);
            expect(currentId()).toBe('a');
        });

        it('explains a Ctrl+click on a row that cannot be ticked', () => {
            host.refusals.set('b', 'Already selected with its folder');
            clickRow('b', { ctrlKey: true });
            expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Already selected with its folder' }));
            expect(host.ticked.size).toBe(0);
        });

        it('selects the range from the anchor with Shift+click, redrawing it from the same anchor', () => {
            host.list = [...host.list, { id: 'd', name: 'delta' }];
            fixture.detectChanges();
            clickRow('b');
            clickRow('d', { shiftKey: true });
            expect(ticked()).toEqual(['b', 'c', 'd']);
            expect(currentId()).toBe('d');
            clickRow('a', { shiftKey: true });
            expect(ticked()).toEqual(['a', 'b']);
        });

        it('takes the anchor from the keyboard when nothing was clicked', () => {
            press('ArrowDown');
            clickRow('c', { shiftKey: true });
            expect(ticked()).toEqual(['b', 'c']);
        });

        it('lets Shift+arrow grow and shrink a Shift+click range while Shift is held', () => {
            host.list = [...host.list, { id: 'd', name: 'delta' }];
            fixture.detectChanges();
            clickRow('a');
            clickRow('c', { shiftKey: true });
            press('ArrowUp', { shiftKey: true });
            expect(ticked()).toEqual(['a', 'b']);
            press('ArrowDown', { shiftKey: true });
            press('ArrowDown', { shiftKey: true });
            expect(ticked()).toEqual(['a', 'b', 'c', 'd']);
        });

        it('keeps the page from selecting text on Shift+click, and takes focus', () => {
            const outside = document.createElement('button');
            document.body.appendChild(outside);
            outside.focus();
            const cell = table.querySelector<HTMLElement>('tr[data-row-id="b"] td:nth-child(2)')!;
            const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, shiftKey: true, button: 0 });
            cell.dispatchEvent(down);
            expect(down.defaultPrevented).toBe(true);
            clickRow('b', { shiftKey: true });
            expect(document.activeElement).toBe(table);
            outside.remove();
        });

        it('leaves a plain mousedown alone, so a row still drags', () => {
            const cell = table.querySelector<HTMLElement>('tr[data-row-id="b"] td:nth-child(2)')!;
            const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
            cell.dispatchEvent(down);
            expect(down.defaultPrevented).toBe(false);
        });

        it('only moves the cursor on a touch or pen tap', () => {
            clickRow('b', {}, 'touch');
            clickRow('c', {}, 'pen');
            expect(host.ticked.size).toBe(0);
            expect(currentId()).toBe('c');
        });

        it('takes a tap from its pointerdown when the click does not say which pointer made it', () => {
            const cell = table.querySelector<HTMLElement>('tr[data-row-id="b"] td:nth-child(2)')!;
            cell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
            cell.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            fixture.detectChanges();
            expect(host.ticked.size).toBe(0);
            expect(currentId()).toBe('b');
        });

        it('keeps a Ctrl+click toggle through the second click of a double-click', () => {
            clickRow('b', { ctrlKey: true, detail: 1 });
            clickRow('b', { ctrlKey: true, detail: 2 });
            expect(ticked()).toEqual(['b']);
        });

        it('selects nothing for a row the list does not hold yet', () => {
            clickRow('b');
            const stray = table.querySelector<HTMLElement>('tr[data-row-id="c"]')!;
            stray.setAttribute('data-row-id', 'zz');
            stray.querySelector('td:nth-child(2)')!
                .dispatchEvent(new PointerEvent('click', { bubbles: true, pointerType: 'mouse' }));
            fixture.detectChanges();
            expect(ticked()).toEqual(['b']);
            expect(host.cursor.currentRow()?.id).toBe('b');
        });

        it('leaves the selection to a row control: a checkbox, a toggler or the menu button', () => {
            host.ticked.add('a');
            table.querySelector<HTMLInputElement>('tr[data-row-id="b"] input.tick')!.click();
            table.querySelector<HTMLElement>('tr[data-row-id="c"] .toggler')!.click();
            table.querySelector<HTMLElement>('tr[data-row-id="b"] .row-kebab')!.click();
            fixture.detectChanges();
            expect(ticked()).toEqual(['a']);
            expect(currentId()).toBe('b');
        });
    });

    /** Prefers a row far down a 30-row list, lets it land, and returns the scroller. */
    async function landFarDown(): Promise<HTMLElement> {
        host.list = Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, name: `row ${i}` }));
        fixture.detectChanges();
        host.cursor.prefer('r25');
        fixture.detectChanges();
        await nextFrame();
        return fixture.nativeElement.querySelector('.p-virtualscroller') as HTMLElement;
    }

    it('brings a preferred row into view once it is listed', async () => {
        const scroller = await landFarDown();
        expect(currentId()).toBe('r25');
        expect(scroller.scrollTop).toBeGreaterThan(0);
    });

    it('brings a preferred row back into view when the list is scrolled to the top under it', async () => {
        const scroller = await landFarDown();
        scroller.scrollTop = 0;
        await nextFrame();
        await nextFrame();
        expect(scroller.scrollTop).toBeGreaterThan(0);
    });

    it('leaves the list where the user scrolls it while a preferred row is settling', async () => {
        const scroller = await landFarDown();
        scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
        scroller.scrollTop = 0;
        await nextFrame();
        await nextFrame();
        expect(scroller.scrollTop).toBe(0);
    });

    describe('in a tree', () => {
        beforeEach(() => {
            host.role = 'treegrid';
            host.list = [
                { id: 'f', name: 'folder', folder: true, expanded: false },
                { id: 'z', name: 'zed' },
            ];
            host.host.tree = {
                isFolder: r => !!r.folder,
                isExpanded: r => !!r.expanded,
                setExpanded: (r, expanded) => {
                    r.expanded = expanded;
                    const rest = host.list.filter(x => x.parent !== r.id);
                    host.list = expanded
                        ? [rest[0], { id: 'f/k', name: 'kid', parent: 'f' }, ...rest.slice(1)]
                        : rest;
                },
                parentId: r => r.parent ?? null,
            };
            fixture.detectChanges();
        });

        it('opens a folder with →, then moves into it', () => {
            press('ArrowRight');
            expect(host.list.length).toBe(3);
            expect(currentId()).toBe('f');
            press('ArrowRight');
            expect(currentId()).toBe('f/k');
        });

        it('drops a preferred row once the user presses a key', () => {
            host.cursor.prefer('f/k');
            fixture.detectChanges();
            press('ArrowRight');
            expect(host.list.map(r => r.id)).toContain('f/k');
            expect(currentId()).toBe('f');
        });

        it('goes to the parent with ← and then closes it', () => {
            press('ArrowRight');
            press('ArrowRight');
            press('ArrowLeft');
            expect(currentId()).toBe('f');
            press('ArrowLeft');
            expect(host.list.length).toBe(2);
        });

        it('opens and closes a folder with Enter instead of opening it as a file', () => {
            press('Enter');
            expect(host.list.length).toBe(3);
            expect(host.host.open).not.toHaveBeenCalled();
        });
    });
});
