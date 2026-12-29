import type { Mock } from 'vitest';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TieredMenuModule } from 'primeng/tieredmenu';
import { MenuItem } from 'primeng/api';
import { Subject } from 'rxjs';
import { ItemMenuComponent } from './item-menu.component';
import { ItemMenuActionService } from './item-menu-action.service';
import { ItemMenuEvent } from './ItemMenuEvent';

describe('ItemMenuComponent', () => {

    let fixture: ComponentFixture<ItemMenuComponent>;
    let component: ItemMenuComponent;
    let requests: Subject<ItemMenuEvent>;
    let entriesKnown: Subject<void> | null;
    let entryForKey: MenuItem | undefined;

    const MENU_NAME = 'Item actions. You have read only access here';

    beforeEach(() => {
        requests = new Subject<ItemMenuEvent>();
        entriesKnown = null;
        entryForKey = undefined;
        TestBed.configureTestingModule({
            declarations: [ItemMenuComponent],
            imports: [TieredMenuModule, NoopAnimationsModule],
            providers: [{
                    provide: ItemMenuActionService,
                    useValue: {
                        getItemActionMenuItems: (event: ItemMenuEvent) => [{ label: 'Delete ' + event.item.name }],
                        menuAriaLabel: () => MENU_NAME,
                        whenEntriesKnown: () => entriesKnown,
                        entryForKey: () => entryForKey,
                    },
                }],
        });

        fixture = TestBed.createComponent(ItemMenuComponent);
        component = fixture.componentInstance;
        component.itemMenu = requests;
        fixture.detectChanges();
    });

    const openMenu = (name = 'x.txt') => {
        vi.spyOn(component.menu, 'show').mockImplementation(() => undefined);
        requests.next({
            storageDescriptor: { connectionId: 'c', rootId: 'b' },
            browserEvent: new MouseEvent('click'),
            item: { id: 'a/' + name, parentId: 'a/', displayPath: 'a/' + name, name,
                isFolder: false, extension: 'txt' },
        });
        fixture.detectChanges();
    };

    // The popup's own name is where a greyed entry's reason reaches a reader that cannot
    // hover, so an unbound ariaLabel silently costs the whole explanation.
    it('gives the popup the name the action service computed', () => {
        openMenu();

        expect(component.menu.ariaLabel).toBe(MENU_NAME);
    });

    it('takes the entries the action service built', () => {
        openMenu();

        expect(component.shareContextMenuItems.map(i => i.label)).toEqual(['Delete x.txt']);
    });

    describe('the keys it shows', () => {
        const press = (key: string) => {
            const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
            document.body.dispatchEvent(event);
            return event;
        };
        let hide: Mock;

        beforeEach(() => hide = vi.spyOn(component.menu, 'hide').mockImplementation(() => undefined) as unknown as Mock);

        it('run their entry and close the menu while it is open', () => {
            const command = vi.fn();
            entryForKey = { label: 'Rename', command };
            openMenu();
            component.menu.visible = true;

            expect(press('F2').defaultPrevented).toBe(true);
            expect(command).toHaveBeenCalledTimes(1);
            expect(hide).toHaveBeenCalled();
        });

        it('do nothing while it is closed', () => {
            const command = vi.fn();
            entryForKey = { label: 'Rename', command };

            expect(press('F2').defaultPrevented).toBe(false);
            expect(command).not.toHaveBeenCalled();
        });

        it('leave the menu open on a greyed entry, which says why', () => {
            entryForKey = { label: 'Rename', disabled: true };
            openMenu();
            component.menu.visible = true;

            expect(press('F2').defaultPrevented).toBe(true);
            expect(hide).not.toHaveBeenCalled();
        });
    });

    // One menu serves every item: a late answer for the first must not rebuild it for the second.
    it('ignores an answer for the item it showed before', () => {
        const first = new Subject<void>();
        entriesKnown = first;
        openMenu('first.txt');
        entriesKnown = null;
        openMenu('second.txt');

        first.next();

        expect(component.shareContextMenuItems.map(i => i.label)).toEqual(['Delete second.txt']);
    });

    it('stops waiting once the menu is hidden', () => {
        const answer = new Subject<void>();
        entriesKnown = answer;
        openMenu('first.txt');
        component.menuHidden();

        expect(answer.observed).toBe(false);
    });
});

/**
 * A denied entry is `disabled` for the real aria-disabled that only `disabled` binds — it does
 * NOT stop TieredMenu acting on a click, which is why the entry carries no command.
 * `disabled` also adds .p-disabled,
 * whose pointer-events:none would silence the tooltip that says why the entry is greyed —
 * so styles.scss restores it. These render the menu for real, because that pairing is the
 * whole trade-off and neither half is visible in the MenuItem alone.
 */
describe('a denied menu entry, rendered', () => {

    @Component({
        template: '<p-tieredMenu [model]="items"></p-tieredMenu>',
        standalone: false,
        changeDetection: ChangeDetectionStrategy.Eager,
    })
    class MenuHostComponent {
        clicked: string[] = [];
        items: MenuItem[] = [
            { label: 'Delete', disabled: true, styleClass: 'sv-menu-item-denied',
                command: () => this.clicked.push('Delete') },
            { label: 'Download' },
        ];
    }

    let fixture: ComponentFixture<MenuHostComponent>;

    beforeEach(() => {
        TestBed.configureTestingModule({
            declarations: [MenuHostComponent],
            imports: [TieredMenuModule, NoopAnimationsModule],
        });
        fixture = TestBed.createComponent(MenuHostComponent);
        fixture.detectChanges();
    });

    const entries = () => Array.from(fixture.nativeElement.querySelectorAll('li.p-tieredmenu-item')) as HTMLElement[];

    it('carries the greying class and PrimeNG disabled state on one element', () => {
        const [denied, live] = entries();

        expect(denied.classList).toContain('sv-menu-item-denied');
        expect(denied.classList, 'styleClass must not displace ngClass').toContain('p-disabled');
        expect(denied.getAttribute('aria-disabled')).toBe('true');
        // TieredMenu omits the attribute rather than binding "false", which reads the same
        // to a screen reader.
        expect(live.getAttribute('aria-disabled')).toBeNull();
    });

    // TieredMenuSub.onItemClick invokes `command` without consulting `disabled` — unlike the
    // plain Menu this replaced — and restoring pointer-events for the tooltip is what
    // lets the click land. This is why a denied entry is built with no command at all.
    it('still runs a command PrimeNG was given, disabled or not', () => {
        const content = entries()[0].querySelector('.p-tieredmenu-item-content') as HTMLElement;

        content.click();

        expect(fixture.componentInstance.clicked).toEqual(['Delete']);
    });

    // The theme dims .p-disabled to .6 on the <li> itself; a second opacity on the link
    // inside compounded to roughly .3. Karma loads styles.scss but not the theme, so the
    // link reads 1 here exactly when this stylesheet adds no dimming of its own.
    it('adds no dimming of its own on top of the disabled state', () => {
        const link = entries()[0].querySelector('.p-tieredmenu-item-link') as HTMLElement;

        expect(getComputedStyle(link).opacity).toBe('1');
    });

    it('stays hoverable, so the tooltip explaining the denial still fires', () => {
        const denied = entries()[0];
        const link = denied.querySelector('.p-tieredmenu-item-link') as HTMLElement;

        expect(getComputedStyle(denied).pointerEvents).not.toBe('none');
        expect(getComputedStyle(link).pointerEvents, '.p-disabled * would silence the tooltip on the label too').not.toBe('none');
    });
});

/**
 * A submenu is not free in PrimeNG's plain Menu: one entry carrying `items` flips the whole
 * component into grouped mode, where every top-level entry becomes an inert
 * `li.p-menu-submenu-label`. TieredMenu is what renders a real flyout, and this asserts the
 * distinction that choice rests on — sibling entries stay clickable.
 */
describe('a menu carrying a submenu, rendered', () => {

    @Component({
        template: '<p-tieredMenu [model]="items"></p-tieredMenu>',
        standalone: false,
        changeDetection: ChangeDetectionStrategy.Eager,
    })
    class SubmenuHostComponent {
        clicked: string[] = [];
        items: MenuItem[] = [
            { label: 'Download', command: () => this.clicked.push('Download') },
            {
                label: 'Send to Drive',
                items: [{ label: 'doc', command: () => this.clicked.push('doc') }],
            },
            { label: 'Delete', command: () => this.clicked.push('Delete') },
        ];
    }

    let fixture: ComponentFixture<SubmenuHostComponent>;

    beforeEach(() => {
        TestBed.configureTestingModule({
            declarations: [SubmenuHostComponent],
            imports: [TieredMenuModule, NoopAnimationsModule],
        });
        fixture = TestBed.createComponent(SubmenuHostComponent);
        fixture.detectChanges();
    });

    // The click handler sits on .p-tieredmenu-item-content, not the inner link.
    const rootItems = () => Array.from(fixture.nativeElement.querySelectorAll('ul.p-tieredmenu-root-list > li.p-tieredmenu-item')) as HTMLElement[];

    it('leaves every sibling entry clickable', () => {
        const items = rootItems();

        expect(items.map(li => li.querySelector('.p-tieredmenu-item-label').textContent.trim()))
            .toEqual(['Download', 'Send to Drive', 'Delete']);

        (items[0].querySelector('.p-tieredmenu-item-content') as HTMLElement).click();
        (items[2].querySelector('.p-tieredmenu-item-content') as HTMLElement).click();

        expect(fixture.componentInstance.clicked).toEqual(['Download', 'Delete']);
    });

    it('nests the destination under its parent rather than inline', () => {
        const parent = rootItems()[1];
        // PrimeNG 21 draws a submenu's entries once its parent is opened.
        (parent.querySelector('.p-tieredmenu-item-content') as HTMLElement).click();
        fixture.detectChanges();

        expect(parent.querySelector('.p-tieredmenu-submenu .p-tieredmenu-item-label').textContent.trim())
            .toBe('doc');
    });

    it('renders no inert submenu headers', () => {
        expect(fixture.nativeElement.querySelectorAll('.p-menu-submenu-label').length).toBe(0);
    });
});
