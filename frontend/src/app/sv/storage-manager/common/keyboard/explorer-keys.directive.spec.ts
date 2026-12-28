import type { MockedObject } from 'vitest';
import { Component, CUSTOM_ELEMENTS_SCHEMA, NgZone, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MessageService } from 'primeng/api';
import { ExplorerToolbarSlotRegistry } from '../../service/explorer-toolbar-slot-registry.service';
import { ExplorerPanesService } from '../../service/explorer-panes.service';
import { ActionRow, ActionTarget } from './action-target';
import { CurrentRowDirective } from './current-row/current-row.directive';
import { CurrentRowHost } from './current-row/current-row-host';
import { ExplorerCommandsService, OPEN_FOLDER_FIRST, SELECT_FIRST } from './explorer-commands.service';
import { ExplorerKeysDirective } from './explorer-keys.directive';
import { KEY_PLATFORM } from './key-platform';
import { PANE_KEYS } from './pane-keys';
import { MENU_BAR } from './menu-bar';
import { ShortcutListService } from './shortcut-list.service';
import { PaneTransferService } from './pane-transfer.service';
import { commandShortcut } from './shortcuts';
import { spyObj } from '../../../../../testing/spy-obj';

@Component({
    template: `
        <div class="explorer-shell" appExplorerKeys>
            <button class="toolbar">Rename</button>
            <input class="name" type="text">
            <input class="tick" type="checkbox">
            <p class="note">Some words to select</p>
            <table data-keyboard-list tabindex="0"><tbody><tr><td class="cell">row name</td></tr></tbody></table>
            <div class="p-dialog"><button class="in-dialog">OK</button></div>
            <textarea class="notes"></textarea>
            <div class="editable" contenteditable="true">text</div>
            <div class="p-overlay"><button class="in-overlay">OK</button></div>
            <div class="p-tieredmenu"><a class="in-menu" tabindex="0">Delete</a></div>
            <span class="combo" role="combobox" aria-haspopup="listbox" aria-expanded="true" tabindex="0">bucket</span>
            <ul role="tree">
                <li role="treeitem" aria-expanded="true">
                    <span class="open-node" tabindex="0">folder</span>
                    <ul><li class="child-node" role="treeitem" aria-expanded="false" tabindex="0">child</li></ul>
                </li>
            </ul>
        </div>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
}

const ROW: ActionRow = {
    item: { id: 'a.txt', parentId: '', displayPath: 'a.txt', name: 'a.txt', isFolder: false, extension: 'txt' },
};

function fakeTarget(rows: ActionRow[] = [ROW]): MockedObject<ActionTarget> {
    const target = spyObj<ActionTarget>('ActionTarget', ['rows', 'ticked', 'refusal', 'run', 'destination']);
    target.rows.mockReturnValue(rows);
    target.ticked.mockReturnValue(rows);
    target.refusal.mockReturnValue(null);
    target.destination.mockReturnValue(null);
    return target;
}

describe('ExplorerKeysDirective', () => {
    let fixture: ComponentFixture<HostComponent>;
    let root: HTMLElement;
    let registry: ExplorerToolbarSlotRegistry;
    let messages: MockedObject<MessageService>;
    let target: MockedObject<ActionTarget>;
    const extras: HTMLElement[] = [];

    function press(selector: string, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
        root.querySelector(selector)!.dispatchEvent(event);
        return event;
    }

    function select(selector: string): void {
        const range = document.createRange();
        range.selectNodeContents(root.querySelector(selector)!);
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
    }

    beforeEach(() => {
        messages = spyObj<MessageService>('MessageService', ['add']);
        TestBed.configureTestingModule({
            declarations: [HostComponent, ExplorerKeysDirective],
            providers: [
                ExplorerToolbarSlotRegistry,
                { provide: ExplorerPanesService, useValue: { focusedId: 'p1' } },
                { provide: MessageService, useValue: messages },
                { provide: KEY_PLATFORM, useValue: 'other' },
                { provide: PANE_KEYS, useValue: false },
            ],
        });
        fixture = TestBed.createComponent(HostComponent);
        document.body.appendChild(fixture.nativeElement);
        fixture.detectChanges();
        root = fixture.nativeElement;
        registry = TestBed.inject(ExplorerToolbarSlotRegistry);
        target = fakeTarget();
        registry.setActionTarget('p1', target);
    });

    afterEach(() => {
        document.getSelection()?.removeAllRanges();
        extras.splice(0).forEach(element => element.remove());
        (fixture.nativeElement as HTMLElement).remove();
    });

    it('runs a command key on the focused pane, with its rows, and keeps the key from the page', () => {
        const other = fakeTarget();
        registry.setActionTarget('p2', other);

        const event = press('table', 'F2');

        expect(target.run).toHaveBeenCalledTimes(1);

        expect(target.run).toHaveBeenCalledWith('rename', [ROW], 'keys');
        expect(other.run).not.toHaveBeenCalled();
        expect(event.defaultPrevented).toBe(true);
    });

    it('opens the key list with ?, even with no pane to act on', () => {
        registry.clearActionTarget('p1', target);

        press('table', '?', { code: 'Slash', shiftKey: true });

        expect(TestBed.inject(ShortcutListService).visible()).toBe(true);
        expect(target.run).not.toHaveBeenCalled();
    });

    it('acts from anywhere in the explorer, a checkbox included', () => {
        press('.toolbar', 'Delete');
        press('.tick', 'a', { code: 'KeyA', ctrlKey: true });

        expect(vi.mocked(target.run).mock.calls).toEqual([['delete', [ROW], 'keys'], ['selectAll', [ROW], 'keys']]);
    });

    it('shows the refusal and runs nothing', () => {
        target.refusal.mockReturnValue('Select one item to rename.');

        const event = press('table', 'F2');

        expect(target.run).not.toHaveBeenCalled();
        expect(messages.add).toHaveBeenCalledTimes(1);
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Select one item to rename.' }));
        expect(event.defaultPrevented).toBe(true);
    });

    it('refuses without a message when the reason is empty', () => {
        target.refusal.mockReturnValue('');

        press('table', 'F2');

        expect(target.run).not.toHaveBeenCalled();
        expect(messages.add).not.toHaveBeenCalled();
    });

    it('does nothing for a key that needs rows when there are none', () => {
        target.rows.mockReturnValue([]);

        const event = press('table', 'F2');

        expect(target.refusal).not.toHaveBeenCalled();
        expect(target.run).not.toHaveBeenCalled();
        expect(messages.add).not.toHaveBeenCalled();
        expect(event.defaultPrevented).toBe(true);
    });

    it('pastes with no rows', () => {
        target.rows.mockReturnValue([]);

        press('table', 'v', { code: 'KeyV', ctrlKey: true });

        expect(target.run).toHaveBeenCalledTimes(1);

        expect(target.run).toHaveBeenCalledWith('paste', [], 'keys');
    });

    it('keeps the key when the focused pane has no target', () => {
        registry.clearActionTarget('p1', target);

        expect(press('table', 'F2').defaultPrevented).toBe(true);
    });

    describe('answers the menu whether a command can run', () => {
        const refusal = (action: Parameters<typeof commandShortcut>[0], pane?: number) =>
            TestBed.inject(ExplorerCommandsService).refusal(commandShortcut(action), pane);

        it('with the target\'s own answer', () => {
            target.refusal.mockImplementation(action => action === 'delete' ? 'This connection cannot delete items.' : null);
            expect(refusal('rename')).toBeNull();
            expect(refusal('delete')).toBe('This connection cannot delete items.');
        });

        it('asks for a selection where the key would just do nothing', () => {
            target.rows.mockReturnValue([]);
            target.ticked.mockReturnValue([]);
            expect(refusal('rename')).toBe(SELECT_FIRST);
            expect(refusal('paste')).toBeNull();
        });

        // The current row is drawn only while its list has keyboard focus: with nothing ticked,
        // a menu Delete took the folder's first row, which nothing on screen marked.
        it('asks for a selection while only the current row would answer, as the toolbar does', () => {
            target.ticked.mockReturnValue([]);
            expect(refusal('delete')).toBe(SELECT_FIRST);
            TestBed.inject(ExplorerCommandsService).run(commandShortcut('delete'));
            expect(target.run).not.toHaveBeenCalled();
            press('table', 'Delete');
            expect(target.run).toHaveBeenCalledWith('delete', [ROW], 'keys');
        });

        it('asks for a folder when the focused pane has none', () => {
            registry.clearActionTarget('p1', target);
            expect(refusal('newFolder')).toBe(OPEN_FOLDER_FIRST);
            expect(refusal('help')).toBeNull();
        });

        it('takes the current row while its list holds focus, as the key would', () => {
            target.ticked.mockReturnValue([]);
            const table = root.querySelector<HTMLElement>('table')!;
            table.setAttribute('aria-activedescendant', 'row-1');
            table.focus();
            expect(refusal('delete')).toBeNull();
            TestBed.inject(ExplorerCommandsService).run(commandShortcut('delete'));
            expect(target.run).toHaveBeenCalledWith('delete', [ROW], 'menu');
            table.removeAttribute('aria-activedescendant');
            (document.activeElement as HTMLElement).blur();
        });

        it('asks the target where the menu would write, not where the keys would', () => {
            refusal('newFolder');
            expect(target.refusal).toHaveBeenCalledWith('newFolder', [ROW], 'menu');
        });

        it('runs nothing while answering', () => {
            refusal('rename');
            refusal('delete');
            expect(target.run).not.toHaveBeenCalled();
            expect(messages.add).not.toHaveBeenCalled();
        });
    });

    it('leaves list keys and plain typing alone', () => {
        expect(press('table', 'ArrowDown').defaultPrevented).toBe(false);
        expect(press('table', 'x', { code: 'KeyX' }).defaultPrevented).toBe(false);
        expect(target.rows).not.toHaveBeenCalled();
    });

    it('lets keys through from a text field, while composing, from a dialog, or once handled', () => {
        expect(press('.name', 'F2').defaultPrevented).toBe(false);
        press('table', 'F2', { isComposing: true });
        press('table', 'F2', { keyCode: 229 } as KeyboardEventInit);
        press('.in-dialog', 'Delete');
        root.querySelector('table')!.addEventListener('keydown', e => e.preventDefault(), { once: true });
        press('table', 'F2');

        expect(target.run).not.toHaveBeenCalled();
    });

    it('lets keys through from a textarea, an editable element, an overlay or a menu', () => {
        press('.notes', 'Delete');
        press('.editable', 'Delete');
        press('.in-overlay', 'Delete');
        press('.in-menu', 'Delete');

        expect(target.run).not.toHaveBeenCalled();
    });

    it('lets keys through from an open dropdown, but not from an open folder in a tree', () => {
        press('.combo', 'Delete');
        press('.combo', 'a', { code: 'KeyA', ctrlKey: true });
        expect(target.run).not.toHaveBeenCalled();

        press('.open-node', 'Delete');
        press('.child-node', 'Delete');
        expect(target.run).toHaveBeenCalledTimes(2);
    });

    it('ignores a held key repeating, and keeps it from the page', () => {
        const event = press('table', 'v', { code: 'KeyV', ctrlKey: true, repeat: true });

        expect(target.run).not.toHaveBeenCalled();
        expect(event.defaultPrevented).toBe(true);
    });

    it('stops a matched key from reaching the page, and lets others bubble', () => {
        const seen: string[] = [];
        const listener = (e: Event) => seen.push((e as KeyboardEvent).key);
        root.addEventListener('keydown', listener);

        press('table', 'F2');
        press('table', 'ArrowDown');
        root.removeEventListener('keydown', listener);

        expect(seen).toEqual(['ArrowDown']);
    });

    it('enters the Angular zone only for a command key', () => {
        const zone = TestBed.inject(NgZone);
        vi.spyOn(zone, 'run');

        press('table', 'ArrowDown');
        press('table', 'x', { code: 'KeyX' });
        expect(zone.run).not.toHaveBeenCalled();

        let inZone = false;
        target.run.mockImplementation(() => inZone = NgZone.isInAngularZone());
        press('table', 'F2');
        expect(inZone).toBe(true);
    });

    it('lets keys through while a modal dialog is open, but not for a panel that is not modal', () => {
        const mask = document.createElement('div');
        mask.className = 'p-dialog-mask';
        document.body.appendChild(mask);
        extras.push(mask);

        press('table', 'F2');
        expect(target.run).toHaveBeenCalledTimes(1);

        mask.classList.add('p-overlay-mask');
        press('table', 'F2');
        expect(target.run).toHaveBeenCalledTimes(1);
    });

    it('leaves Ctrl+C to the browser when the user has selected text outside the lists', () => {
        select('.note');
        const copy = press('table', 'c', { code: 'KeyC', ctrlKey: true });
        press('table', 'x', { code: 'KeyX', ctrlKey: true });

        select('.cell');
        press('table', 'c', { code: 'KeyC', ctrlKey: true });

        expect(copy.defaultPrevented).toBe(false);
        expect(vi.mocked(target.run).mock.calls).toEqual([['cut', [ROW], 'keys'], ['copy', [ROW], 'keys']]);
    });
});

interface ListRow {
    id: string;
    name: string;
}

@Component({
    template: `
        <div class="explorer-shell" appExplorerKeys>
            <div [appCurrentRow]="host">
                <table><tbody>
                    <tr *ngFor="let r of list" [attr.data-row-id]="r.id"><td>{{ r.name }}</td></tr>
                </tbody></table>
            </div>
        </div>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class ShellWithListComponent {
    list: ListRow[] = [{ id: 'a', name: 'alpha' }, { id: 'b', name: 'beta' }];
    ticked = new Set<string>();
    host: CurrentRowHost<ListRow> = {
        rows: () => this.list,
        idOf: r => r.id,
        nameOf: r => r.name,
        frozenCount: () => 0,
        isTicked: r => this.ticked.has(r.id),
        tickRefusal: () => null,
        setTicked: (r, on) => on ? this.ticked.add(r.id) : this.ticked.delete(r.id),
        hasTicks: () => this.ticked.size > 0,
        replaceTicks: rows => {
            this.ticked.clear();
            rows.forEach(r => this.ticked.add(r.id));
        },
        clearTicks: () => this.ticked.clear(),
        open: vi.fn(),
        scrollToIndex: () => undefined,
    };
}

describe('ExplorerKeysDirective Refresh key', () => {
    function setUp(menuBar: boolean): { target: MockedObject<ActionTarget>; press: () => KeyboardEvent; done: () => void } {
        TestBed.configureTestingModule({
            declarations: [HostComponent, ExplorerKeysDirective],
            providers: [
                ExplorerToolbarSlotRegistry,
                { provide: ExplorerPanesService, useValue: { focusedId: 'p1' } },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: KEY_PLATFORM, useValue: 'other' },
                { provide: PANE_KEYS, useValue: false },
                { provide: MENU_BAR, useValue: menuBar },
            ],
        });
        const fixture = TestBed.createComponent(HostComponent);
        document.body.appendChild(fixture.nativeElement);
        fixture.detectChanges();
        const target = fakeTarget();
        TestBed.inject(ExplorerToolbarSlotRegistry).setActionTarget('p1', target);
        const press = () => {
            const event = new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', ctrlKey: true, bubbles: true, cancelable: true });
            fixture.nativeElement.querySelector('table').dispatchEvent(event);
            return event;
        };
        return { target, press, done: () => (fixture.nativeElement as HTMLElement).remove() };
    }

    it('refreshes the folder with Ctrl+R where the host has a menu bar', () => {
        const { target, press, done } = setUp(true);
        expect(press().defaultPrevented).toBe(true);
        expect(target.run).toHaveBeenCalledWith('refresh', [ROW], 'keys');
        done();
    });

    it('leaves Ctrl+R to the browser, which reloads the page', () => {
        const { target, press, done } = setUp(false);
        expect(press().defaultPrevented).toBe(false);
        expect(target.run).not.toHaveBeenCalled();
        done();
    });
});

describe('ExplorerKeysDirective with the current-row directive', () => {
    let fixture: ComponentFixture<ShellWithListComponent>;
    let table: HTMLTableElement;
    let target: MockedObject<ActionTarget>;

    function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
        table.dispatchEvent(event);
        fixture.detectChanges();
        return event;
    }

    beforeEach(() => {
        TestBed.configureTestingModule({
            declarations: [ShellWithListComponent, ExplorerKeysDirective, CurrentRowDirective],
            providers: [
                ExplorerToolbarSlotRegistry,
                { provide: ExplorerPanesService, useValue: { focusedId: 'p1' } },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: KEY_PLATFORM, useValue: 'other' },
            ],
        });
        fixture = TestBed.createComponent(ShellWithListComponent);
        document.body.appendChild(fixture.nativeElement);
        fixture.detectChanges();
        table = fixture.nativeElement.querySelector('table');
        target = fakeTarget();
        TestBed.inject(ExplorerToolbarSlotRegistry).setActionTarget('p1', target);
    });

    afterEach(() => (fixture.nativeElement as HTMLElement).remove());

    it('gets command keys pressed on the list', () => {
        press('Delete');
        press('Enter', { altKey: true });

        expect(vi.mocked(target.run).mock.calls).toEqual([['delete', [ROW], 'keys'], ['properties', [ROW], 'keys']]);
    });

    it('leaves the list its own keys', () => {
        const space = press(' ');
        const enter = press('Enter');

        expect(space.defaultPrevented).toBe(true);
        expect(enter.defaultPrevented).toBe(true);
        expect(fixture.componentInstance.ticked.has('a')).toBe(true);
        expect(fixture.componentInstance.host.open).toHaveBeenCalled();
        expect(target.rows).not.toHaveBeenCalled();
    });
});

@Component({
    template: `
        <div appExplorerKeys>
            <div data-pane-id="p1">
                <table class="tree" data-keyboard-list tabindex="0"></table>
                <app-file-list><table class="list" data-keyboard-list tabindex="0"></table></app-file-list>
            </div>
            <div data-pane-id="p2">
                <table class="list" data-keyboard-list tabindex="0"></table>
            </div>
        </div>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class TwoPanesHostComponent {
}

describe('ExplorerKeysDirective pane keys', () => {
    let fixture: ComponentFixture<TwoPanesHostComponent>;
    let panes: MockedObject<ExplorerPanesService>;

    function altDigit(digit: number): KeyboardEvent {
        const event = new KeyboardEvent('keydown', { key: String(digit), code: `Digit${digit}`, altKey: true, bubbles: true, cancelable: true });
        fixture.nativeElement.querySelector('.tree').dispatchEvent(event);
        return event;
    }

    beforeEach(() => {
        panes = spyObj<ExplorerPanesService>('ExplorerPanesService', ['focus']);
        Object.assign(panes, { focusedId: 'p1', renderedPanes: [{ id: 'p1' }, { id: 'p2' }] });
        TestBed.configureTestingModule({
            declarations: [TwoPanesHostComponent, ExplorerKeysDirective],
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
            providers: [
                ExplorerToolbarSlotRegistry,
                { provide: ExplorerPanesService, useValue: panes },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
                { provide: KEY_PLATFORM, useValue: 'other' },
                { provide: PANE_KEYS, useValue: false },
            ],
        });
        fixture = TestBed.createComponent(TwoPanesHostComponent);
        document.body.appendChild(fixture.nativeElement);
        fixture.detectChanges();
    });

    afterEach(() => (fixture.nativeElement as HTMLElement).remove());

    it('goes to pane 2 with Alt+2 and focuses its list', () => {
        const event = altDigit(2);

        expect(panes.focus).toHaveBeenCalledTimes(1);

        expect(panes.focus).toHaveBeenCalledWith('p2');
        expect(document.activeElement).toBe(fixture.nativeElement.querySelector('[data-pane-id="p2"] table'));
        expect(event.defaultPrevented).toBe(true);
    });

    it('focuses the file list rather than the folder tree', () => {
        altDigit(1);

        expect(document.activeElement).toBe(fixture.nativeElement.querySelector('[data-pane-id="p1"] .list'));
    });

    it('does nothing, and lets the key through, for a pane that is not there', () => {
        const event = altDigit(3);

        expect(panes.focus).not.toHaveBeenCalled();
        expect(event.defaultPrevented).toBe(false);
    });

    it('goes to a pane the menu picks', () => {
        TestBed.inject(ExplorerCommandsService).run(commandShortcut('focusPane'), 2);

        expect(panes.focus).toHaveBeenCalledTimes(1);

        expect(panes.focus).toHaveBeenCalledWith('p2');
        expect(document.activeElement).toBe(fixture.nativeElement.querySelector('[data-pane-id="p2"] table'));
    });

    it('says a pane the menu picks is not open, rather than doing nothing', () => {
        TestBed.inject(ExplorerCommandsService).run(commandShortcut('focusPane'), 3);

        expect(panes.focus).not.toHaveBeenCalled();
        expect(TestBed.inject(MessageService).add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Pane 3 is not open.' }));
    });

    it('runs a command the menu picks on the focused pane, as its key does', () => {
        const target = fakeTarget();
        TestBed.inject(ExplorerToolbarSlotRegistry).setActionTarget('p1', target);

        TestBed.inject(ExplorerCommandsService).run(commandShortcut('rename'));

        expect(target.run).toHaveBeenCalledTimes(1);

        expect(target.run).toHaveBeenCalledWith('rename', [ROW], 'menu');
    });

    it('tells the menu which panes are open', () => {
        const commands = TestBed.inject(ExplorerCommandsService);
        expect(commands.refusal(commandShortcut('focusPane'), 2)).toBeNull();
        expect(commands.refusal(commandShortcut('focusPane'), 3)).toBe('Pane 3 is not open.');
    });

    it('stops taking menu picks once destroyed', () => {
        const commands = TestBed.inject(ExplorerCommandsService);
        expect(commands.attached).toBe(true);

        fixture.destroy();

        expect(commands.attached).toBe(false);
    });
});

describe('ExplorerKeysDirective transfers to another pane', () => {
    let fixture: ComponentFixture<HostComponent>;
    let registry: ExplorerToolbarSlotRegistry;
    let messages: MockedObject<MessageService>;
    let transfers: PaneTransferService;
    let source: MockedObject<ActionTarget>;
    const SD = { connectionId: 'c', rootId: 'b' } as any;
    const panes = { focusedId: 'p1', renderedPanes: [] as {
            id: string;
            storageDescriptor: any;
        }[] };
    const there = { storageDescriptor: { connectionId: 'c', rootId: 'b2' } as any, prefix: 'x/', level: undefined, readOnlyReason: '',
        label: 'Work S3 · b2/x/' };

    function press(key: string): void {
        fixture.nativeElement.querySelector('table').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }

    function addPane(id: string, destination = there): void {
        panes.renderedPanes.push({ id, storageDescriptor: destination?.storageDescriptor ?? null });
        const target = fakeTarget();
        target.destination.mockReturnValue(destination);
        registry.setActionTarget(id, target);
    }

    beforeEach(() => {
        messages = spyObj<MessageService>('MessageService', ['add']);
        panes.renderedPanes = [{ id: 'p1', storageDescriptor: SD }];
        TestBed.configureTestingModule({
            declarations: [HostComponent, ExplorerKeysDirective],
            providers: [
                ExplorerToolbarSlotRegistry,
                { provide: ExplorerPanesService, useValue: panes },
                { provide: MessageService, useValue: messages },
                { provide: KEY_PLATFORM, useValue: 'other' },
                { provide: PANE_KEYS, useValue: true },
            ],
        });
        fixture = TestBed.createComponent(HostComponent);
        document.body.appendChild(fixture.nativeElement);
        fixture.detectChanges();
        registry = TestBed.inject(ExplorerToolbarSlotRegistry);
        transfers = TestBed.inject(PaneTransferService);
        source = fakeTarget();
        registry.setActionTarget('p1', source);
    });

    afterEach(() => {
        transfers.close();
        (fixture.nativeElement as HTMLElement).remove();
    });

    it('asks for a second pane when there is none', () => {
        addPane('p2', null);

        press('F5');

        expect(messages.add).toHaveBeenCalledTimes(1);

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Open a second pane first.' }));
        expect(transfers.request()).toBeNull();
        expect(source.refusal).not.toHaveBeenCalled();
    });

    it('tells the menu Copy to another pane cannot run with one pane, and can with two', () => {
        const commands = TestBed.inject(ExplorerCommandsService);
        expect(commands.refusal(commandShortcut('copyToPane'))).toBe('Open a second pane first.');
        addPane('p2');
        expect(commands.refusal(commandShortcut('copyToPane'))).toBeNull();
        expect(transfers.request()).toBeNull();
    });

    it('opens the dialog with the other pane chosen', () => {
        addPane('p2');

        press('F5');

        expect(transfers.request()).toEqual({
            action: 'copy',
            source: SD,
            items: [ROW.item],
            choices: [{ paneId: 'p2', destination: there, refusal: null }],
            preselected: 'p2',
        });
        expect(source.refusal).toHaveBeenCalledTimes(1);
        expect(source.refusal).toHaveBeenCalledWith('copyToPane', [ROW], 'keys');
        expect(source.run).not.toHaveBeenCalled();
    });

    it('refuses F6 on the top folder', () => {
        addPane('p2');
        source.refusal.mockReturnValue('The top folder of a connection cannot be moved.');

        press('F6');

        expect(source.refusal).toHaveBeenCalledTimes(1);

        expect(source.refusal).toHaveBeenCalledWith('moveToPane', [ROW], 'keys');
        expect(messages.add).toHaveBeenCalledTimes(1);
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'The top folder of a connection cannot be moved.' }));
        expect(transfers.request()).toBeNull();
    });

    it('shows F6 a pane on a different connection greyed, with why', () => {
        addPane('p2', { ...there, storageDescriptor: { connectionId: 'other', rootId: 'b' } as any });

        press('F6');

        expect(messages.add).not.toHaveBeenCalled();
        expect(transfers.request().choices.map(choice => choice.refusal))
            .toEqual([commandShortcut('moveToPane').refusals.otherConnection]);
    });
});
