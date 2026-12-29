import {
  AfterViewInit,
  Component,
  Input,
  NgZone,
  OnDestroy,
  OnInit,
  ViewChild,
  ChangeDetectionStrategy
} from '@angular/core';
import { MenuItem } from "primeng/api";
import { TieredMenu } from "primeng/tieredmenu";
import { Observable, Subject, Subscription } from "rxjs";
import { takeUntil } from "rxjs/operators";
import { ItemMenuEvent } from "./ItemMenuEvent";
import { DomHandler } from "primeng/dom";
import { ItemMenuActionService } from "./item-menu-action.service";

@Component({
    selector: 'app-item-menu',
    templateUrl: './item-menu.component.html',
    styleUrls: ['./item-menu.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ItemMenuComponent implements OnInit, AfterViewInit, OnDestroy {

    shareContextMenuItems: MenuItem[] = [];
    menuAriaLabel = 'Item actions';
    // A tap emits a compatibility mouseenter first, which opens a submenu, and the click
    // that follows closes it again. PrimeNG's own predicate has to be the one asked, or
    // the two disagree on a laptop that both hovers and touches.
    readonly hoverOpensSubmenus = !DomHandler.isTouchDevice();

    @Input()
    itemMenu: Observable<ItemMenuEvent>;
    /** Off where the explorer's keys do not reach. */
    @Input() showKeys = true;

    @ViewChild(TieredMenu)
    menu: TieredMenu;
    event: Event;
    private target: HTMLElement;
    private heightWatch: ResizeObserver;
    private readonly destroy$ = new Subject<void>();

    constructor(private itemMenuActionService: ItemMenuActionService, private zone: NgZone) {
    }

    ngOnInit() {
        this.zone.runOutsideAngular(() => document.addEventListener('keydown', this.onKeydown, true));
        this.itemMenu.pipe(takeUntil(this.destroy$)).subscribe(event => {
            this.target = event.browserEvent.currentTarget as HTMLElement;
            if (this.menu.visible) {
                this.menu.hide();
                this.menu['cd'].detectChanges();
                //to handle click outside menu correctly - other way hiding old menu happens after showing new menu,
                //and menu can't be closed by click outside menu
                setTimeout(() => this.menuShow(event), 100);
            } else {
                this.menuShow(event);
            }
        })
    }

    ngAfterViewInit()  {
        // redefine alignOverlay to render menu correctly when you click on other item without
        // clicking and closing the menu for previous item
        const that = this.menu;
        this.menu.alignOverlay = () => {
            const target = that.target? that.target : this.target;
            if (that.relativeAlign) DomHandler.relativePosition(that.container, target);
            else {
                DomHandler.absolutePosition(that.container, target);
                this.moveOffTarget(that.container, target);
            }
        }
    }

    /**
     * Beside the button where the menu fits neither above nor below it: PrimeNG then lays the menu
     * over the button, with the pointer on whatever entry lands there, Delete included. On a screen
     * with no room on either side it stays where PrimeNG put it.
     */
    private moveOffTarget(menu: HTMLElement, target: HTMLElement): void {
        const button = target.getBoundingClientRect();
        // Not the menu's rect: it is still scaled down by its opening animation.
        const top = parseFloat(menu.style.top) - window.scrollY;
        const covers = top + menu.offsetHeight > button.top + 1 && top < button.bottom - 1;
        if (!covers) {
            return;
        }
        const before = button.left - menu.offsetWidth;
        const room = document.documentElement.clientWidth;
        const left = button.right + menu.offsetWidth <= room ? button.right : before >= 0 ? before : null;
        if (left !== null) {
            menu.style.left = `${left + window.scrollX}px`;
        }
    }

    /**
     * The keys the open menu shows, which the explorer leaves to an open popup. On the document,
     * and first: the focus moves into the menu only once it has faded in, and PrimeNG would take
     * Alt+Enter as Enter.
     */
    private readonly onKeydown = (event: KeyboardEvent): void => {
        if (event.isComposing || !this.menu?.visible) {
            return;
        }
        const entry = this.itemMenuActionService.entryForKey(this.shareContextMenuItems, event);
        // A plain Enter is the highlighted entry's, where there is one.
        if (!entry || (event.key === 'Enter' && !event.altKey && this.menu.focusedItemInfo().index !== -1)) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        // A greyed entry carries no command; the menu stays, saying why.
        if (event.repeat || !entry.command) {
            return;
        }
        this.zone.run(() => {
            this.menu.hide(event, true);
            entry.command({ originalEvent: event, item: entry });
        });
    };

    ngOnDestroy() {
        document.removeEventListener('keydown', this.onKeydown, true);
        this.stopWatchingHeight();
        this.destroy$.next();
        this.destroy$.complete();
    }

    /** A submenu that expands in place changes the popup's height after it has been
     *  placed, which would leave the entries under it off the bottom of the screen. */
    watchHeight(): void {
        this.stopWatchingHeight();
        const container = this.menu.container as HTMLElement;
        if (!container || typeof ResizeObserver === 'undefined') {
            return;
        }
        let height = container.offsetHeight;
        this.heightWatch = new ResizeObserver(() => {
            if (container.offsetHeight !== height) {
                height = container.offsetHeight;
                this.menu.alignOverlay();
            }
        });
        this.heightWatch.observe(container);
    }

    private entriesWait?: Subscription;

    stopWatchingHeight(): void {
        this.heightWatch?.disconnect();
        this.heightWatch = undefined;
    }

    menuShow(event: ItemMenuEvent) {
        // The menu is shared, so an answer for the item it showed before must not rebuild it now.
        this.stopWaitingForEntries();
        this.buildItems(event);
        this.menu.show(event.browserEvent);
        // An entry that waits on a storage answer (Version history) joins the open menu when it comes.
        this.entriesWait = this.itemMenuActionService.whenEntriesKnown(event)?.pipe(takeUntil(this.destroy$))
            .subscribe(() => this.buildItems(event));
    }

    menuHidden(): void {
        this.stopWatchingHeight();
        this.stopWaitingForEntries();
    }

    private stopWaitingForEntries(): void {
        this.entriesWait?.unsubscribe();
        this.entriesWait = undefined;
    }

    private buildItems(event: ItemMenuEvent): void {
        this.shareContextMenuItems = this.itemMenuActionService.getItemActionMenuItems(event, this.showKeys);
        this.menuAriaLabel = this.itemMenuActionService.menuAriaLabel(this.shareContextMenuItems);
    }
}
