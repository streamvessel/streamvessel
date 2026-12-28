import { Directive, ElementRef, Inject, NgZone, OnDestroy, OnInit, DOCUMENT } from '@angular/core';
import { MessageService } from 'primeng/api';
import { ExplorerToolbarSlotRegistry } from '../../service/explorer-toolbar-slot-registry.service';
import { ExplorerPanesService } from '../../service/explorer-panes.service';
import { KEY_PLATFORM, KeyPlatform } from './key-platform';
import { PANE_KEYS } from './pane-keys';
import { MENU_BAR } from './menu-bar';
import { letThrough, selectsText } from './let-through';
import { KEYBOARD_LIST } from './selectors';
import { CommandShortcut, matchCommand } from './shortcuts';
import { ShortcutListService } from './shortcut-list.service';
import { ActionRow, ActionTarget } from './action-target';
import { ExplorerCommandsService, NOT_AVAILABLE_NOW, OPEN_FOLDER_FIRST, SELECT_FIRST } from './explorer-commands.service';
import { paneChoices, PaneTransferAction } from './pane-choices';
import { PaneTransferService } from './pane-transfer.service';

/** Command keys for the whole explorer; list keys are the current-row directive's. */
@Directive({
    selector: '[appExplorerKeys]',
    standalone: false,
})
export class ExplorerKeysDirective implements OnInit, OnDestroy {
    private detach: () => void = () => undefined;

    constructor(private el: ElementRef<HTMLElement>,
                private zone: NgZone,
                private registry: ExplorerToolbarSlotRegistry,
                private panes: ExplorerPanesService,
                private messages: MessageService,
                private shortcutList: ShortcutListService,
                private transfers: PaneTransferService,
                private commands: ExplorerCommandsService,
                @Inject(KEY_PLATFORM) private platform: KeyPlatform,
                @Inject(PANE_KEYS) private paneKeys: boolean,
                @Inject(MENU_BAR) private menuBar: boolean,
                @Inject(DOCUMENT) private doc: Document) {}

    ngOnInit(): void {
        this.zone.runOutsideAngular(() => this.el.nativeElement.addEventListener('keydown', this.onKeydown));
        this.detach = this.commands.attach(
            (shortcut, paneNumber) => this.zone.run(() => this.pick(shortcut, paneNumber)),
            (shortcut, paneNumber) => this.refusal(shortcut, paneNumber));
    }

    ngOnDestroy(): void {
        this.el.nativeElement.removeEventListener('keydown', this.onKeydown);
        this.detach();
    }

    private readonly onKeydown = (event: KeyboardEvent): void => {
        if (letThrough(event, this.doc)) {
            return;
        }
        const shortcut = matchCommand(event, this.platform, this.paneKeys, this.menuBar);
        if (!shortcut || (shortcut.action === 'copy' && selectsText(this.doc))) {
            return;
        }
        const paneId = shortcut.action === 'focusPane' ? this.paneId(Number(event.code.replace('Digit', ''))) : undefined;
        if (shortcut.action === 'focusPane' && !paneId) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
            this.zone.run(() => this.act(shortcut, paneId));
        }
    };

    private paneId(number: number): string | undefined {
        return this.panes.renderedPanes[number - 1]?.id;
    }

    private paneElement(id: string): HTMLElement | null {
        return this.el.nativeElement.querySelector<HTMLElement>(`[data-pane-id="${id}"]`);
    }

    private focusPane(id: string): void {
        this.panes.focus(id);
        const pane = this.paneElement(id);
        const lists = Array.from(pane?.querySelectorAll<HTMLElement>(KEYBOARD_LIST) ?? []);
        const fileList = lists.find(list => list.closest('app-file-list') && list.getClientRects().length);
        (fileList ?? lists[0])?.focus();
    }

    /**
     * What a menu pick of `shortcut` would meet: null when it runs, else why not. The one gate for
     * the menu: it greys items and `pick` runs only past it. Where a key would just do nothing it
     * gives a reason, since a greyed item and a pick that says why stand in for the key's silence.
     * A pick acts on what the screen shows (`menuRows`), and writes where the toolbar does.
     */
    private refusal(shortcut: CommandShortcut, paneNumber?: number): string | null {
        if (shortcut.action === 'help') {
            return null;
        }
        if (shortcut.action === 'focusPane') {
            return paneNumber !== undefined && this.paneId(paneNumber) ? null : `Pane ${paneNumber} is not open.`;
        }
        const target = this.registry.actionTargetFor(this.panes.focusedId);
        if (!target) {
            return OPEN_FOLDER_FIRST;
        }
        const rows = this.menuRows(target);
        if (shortcut.needsRows && !rows.length) {
            return SELECT_FIRST;
        }
        if ((shortcut.action === 'copyToPane' || shortcut.action === 'moveToPane') && !this.transferPlan(shortcut.action)) {
            return shortcut.refusals.noPane!;
        }
        return target.refusal(shortcut.action, rows, 'menu');
    }

    /**
     * The rows a menu pick acts on: the ticked ones, else the keyboard's current row while it is
     * drawn. It is drawn only while its list (or the folder tree) holds focus; otherwise it is the
     * folder's first row, which nothing on screen marks. So an item is greyed exactly when its key
     * would do nothing too.
     */
    private menuRows(target: ActionTarget): readonly ActionRow[] {
        const ticked = target.ticked();
        return ticked.length || !this.keyboardRowShown() ? ticked : target.rows();
    }

    private keyboardRowShown(): boolean {
        const active = this.doc.activeElement;
        const pane = this.paneElement(this.panes.focusedId) ?? this.el.nativeElement;
        if (!(active instanceof HTMLElement) || !pane.contains(active)) {
            return false;
        }
        return (active.matches(KEYBOARD_LIST) && active.hasAttribute('aria-activedescendant'))
            || !!active.closest('[role="treeitem"]');
    }

    /** A menu pick: past `refusal`, it acts on `menuRows` and writes where the toolbar does. */
    private pick(shortcut: CommandShortcut, paneNumber?: number): void {
        const refusal = this.refusal(shortcut, paneNumber);
        if (refusal !== null) {
            this.refuse(refusal || NOT_AVAILABLE_NOW);
            return;
        }
        if (shortcut.action === 'help') {
            this.shortcutList.open();
            return;
        }
        if (shortcut.action === 'focusPane') {
            this.focusPane(this.paneId(paneNumber!)!);
            return;
        }
        const target = this.registry.actionTargetFor(this.panes.focusedId)!;
        const rows = this.menuRows(target);
        if (shortcut.action === 'copyToPane' || shortcut.action === 'moveToPane') {
            this.openTransfer(shortcut.action, this.transferPlan(shortcut.action)!, rows);
            return;
        }
        target.run(shortcut.action, rows, 'menu');
    }

    /** A key: silent where nothing is there to act on, as keys are elsewhere. */
    private act(shortcut: CommandShortcut, paneId?: string): void {
        if (shortcut.action === 'help') {
            this.shortcutList.open();
            return;
        }
        if (shortcut.action === 'focusPane') {
            this.focusPane(paneId!);
            return;
        }
        const target = this.registry.actionTargetFor(this.panes.focusedId);
        if (!target) {
            return;
        }
        const rows = target.rows();
        if (shortcut.needsRows && !rows.length) {
            return;
        }
        if (shortcut.action === 'copyToPane' || shortcut.action === 'moveToPane') {
            this.transferToPane(shortcut, target, rows);
            return;
        }
        const refusal = target.refusal(shortcut.action, rows, 'keys');
        if (refusal === null) {
            target.run(shortcut.action, rows, 'keys');
        } else {
            this.refuse(refusal);
        }
    }

    /** Where the focused pane could copy or move to; null with no other pane to take it. */
    private transferPlan(action: PaneTransferAction) {
        const source = this.panes.renderedPanes.find(pane => pane.id === this.panes.focusedId)?.storageDescriptor;
        const plan = paneChoices(action, source, this.panes.focusedId,
            this.panes.renderedPanes.map(pane => ({
                id: pane.id,
                destination: this.registry.actionTargetFor(pane.id)?.destination() ?? null,
            })));
        return source && plan.choices.length ? { source, ...plan } : null;
    }

    private transferToPane(shortcut: CommandShortcut, target: ActionTarget, rows: readonly ActionRow[]): void {
        const action = shortcut.action as PaneTransferAction;
        const plan = this.transferPlan(action);
        if (!plan) {
            this.refuse(shortcut.refusals.noPane);
            return;
        }
        const refusal = target.refusal(action, rows, 'keys');
        if (refusal !== null) {
            this.refuse(refusal);
            return;
        }
        this.openTransfer(action, plan, rows);
    }

    private openTransfer(action: PaneTransferAction, plan: NonNullable<ReturnType<ExplorerKeysDirective['transferPlan']>>,
                         rows: readonly ActionRow[]): void {
        const { source, choices, preselected } = plan;
        this.transfers.open({
            action: action === 'copyToPane' ? 'copy' : 'move',
            source,
            items: rows.map(row => row.item),
            choices,
            preselected,
        });
    }

    private refuse(reason: string): void {
        if (reason) {
            this.messages.add({ severity: 'info', summary: reason, life: 4000 });
        }
    }
}
