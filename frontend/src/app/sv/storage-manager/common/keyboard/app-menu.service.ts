import {
    afterEveryRender, ApplicationRef, ComponentRef, createComponent, effect, EnvironmentInjector, Inject, Injectable,
    NgZone, DOCUMENT,
} from '@angular/core';
import { Router } from '@angular/router';
import { MessageService } from 'primeng/api';
import { auditTime, distinctUntilChanged, map, Subject } from 'rxjs';
import { AppMenu, AppMenuState, NativeEditRole } from '../../../../service/runtime/app-menu';
import { NEW_CONNECTION_FROM_MENU, NewConnectionRequests } from '../../service/new-connection-requests.service';
import { menuEntries } from './app-menu-entries';
import { ExplorerCommandsService, NOT_AVAILABLE_NOW } from './explorer-commands.service';
import { KEY_PLATFORM, KeyPlatform } from './key-platform';
import { focusBlocksCommands, overlayOpen, selectsText } from './let-through';
import { PANE_KEYS } from './pane-keys';
import { OPEN_DIALOG } from './selectors';
import { CommandAction, CommandShortcut, SHORTCUTS } from './shortcuts';
import { ShortcutListComponent } from './shortcut-list.component';
import { ShortcutListService } from './shortcut-list.service';

const NATIVE: Partial<Record<CommandAction, NativeEditRole>> =
    { copy: 'copy', cut: 'cut', paste: 'paste', selectAll: 'selectAll' };

/** What runs on any screen, explorer or not. */
const ANYWHERE: ReadonlySet<CommandAction> = new Set<CommandAction>(['help', 'newConnection']);

export const CLOSE_OVERLAY_FIRST = 'Close the open dialog or menu first.';
export const OPEN_CONNECTION_FIRST = 'Open a connection first.';

/** How long the enabled state waits for the page to settle: a burst of selection is one message. */
export const MENU_STATE_AUDIT_MS = 100;

interface Pick {
    shortcut: CommandShortcut;
    paneNumber?: number;
}

function parse(id: string): Pick | null {
    const [action, number] = id.split(':');
    const shortcut = SHORTCUTS.find((s): s is CommandShortcut => s.kind === 'command' && s.action === action);
    return shortcut ? { shortcut, paneNumber: number === undefined ? undefined : Number(number) } : null;
}

function sameState(a: AppMenuState, b: AppMenuState): boolean {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key]);
}

/**
 * The desktop menu bar. Started with the app (`service/app-menu-start.ts`), so it is whole on
 * every screen. A pick either runs or says why it cannot, and an item that cannot run is greyed
 * out, from the same answer (`refusal`).
 */
@Injectable({ providedIn: 'root' })
export class AppMenuService {
    private started = false;
    /** The entries sent, each with the command it runs, parsed once. */
    private picks: readonly (Pick & { id: string })[] = [];
    /** The shortcut list shown where no explorer is on screen to show its own. */
    private shortcutsAlone: ComponentRef<ShortcutListComponent> | null = null;
    private readonly rendered = new Subject<void>();

    constructor(private menu: AppMenu,
                private commands: ExplorerCommandsService,
                private messages: MessageService,
                private shortcutList: ShortcutListService,
                private appRef: ApplicationRef,
                private injector: EnvironmentInjector,
                private zone: NgZone,
                private router: Router,
                private newConnections: NewConnectionRequests,
                @Inject(KEY_PLATFORM) private platform: KeyPlatform,
                @Inject(PANE_KEYS) private paneKeys: boolean,
                @Inject(DOCUMENT) private doc: Document) {}

    start(): void {
        if (this.started || !this.menu.available) {
            return;
        }
        this.started = true;
        const entries = menuEntries(this.platform, this.paneKeys);
        this.menu.set(entries);
        this.picks = entries.flatMap(entry => {
            if (!('id' in entry)) {
                return [];
            }
            const pick = parse(entry.id);
            return pick ? [{ ...pick, id: entry.id }] : [];
        });
        this.menu.commands().subscribe(id => this.pick(id));
        this.trackState();
    }

    /**
     * Whatever changes what can run (a selection, the focused pane, a folder that loads, a dialog,
     * the explorer coming and going) is drawn, so the state is read after each render: at most one
     * reading per `MENU_STATE_AUDIT_MS`, sent only when it differs. All of it outside the zone,
     * or the timer would draw again and read again forever.
     */
    private trackState(): void {
        this.zone.runOutsideAngular(() => {
            this.rendered.pipe(
                auditTime(MENU_STATE_AUDIT_MS),
                map(() => this.enabledState()),
                distinctUntilChanged(sameState),
            ).subscribe(state => this.menu.state(state));
            this.rendered.next();
        });
        afterEveryRender(() => this.zone.runOutsideAngular(() => this.rendered.next()), { injector: this.injector });
    }

    private enabledState(): AppMenuState {
        const state: AppMenuState = {};
        const overlay = this.overlayOpen();
        for (const pick of this.picks) {
            // The clipboard items fall back to the native roles, so they always do something.
            state[pick.id] = !!NATIVE[pick.shortcut.action] || this.refusal(pick, overlay) === null;
        }
        return state;
    }

    /** Null when a pick runs now; otherwise why not, or '' where the explorer gives no reason. */
    /**
     * A dialog or menu in the way. Unlike a key, which a dialog without a mask lets through, a menu
     * pick waits for any dialog: a second Upload… would retarget the open upload dialog, and
     * Refresh would close it.
     */
    private overlayOpen(): boolean {
        return overlayOpen(this.doc) || !!this.doc.querySelector(OPEN_DIALOG);
    }

    private refusal({ shortcut, paneNumber }: Pick, overlay = this.overlayOpen()): string | null {
        // A key pressed in a text field belongs to the field; a menu item picked meanwhile is
        // meant for the explorer. Only a dialog or menu in the way stops it.
        if (overlay) {
            return CLOSE_OVERLAY_FIRST;
        }
        if (ANYWHERE.has(shortcut.action)) {
            return null;
        }
        if (!this.commands.attached) {
            return OPEN_CONNECTION_FIRST;
        }
        return this.commands.refusal(shortcut, paneNumber);
    }

    private pick(id: string): void {
        const pick = parse(id);
        if (!pick) {
            return;
        }
        const { shortcut, paneNumber } = pick;
        const native = NATIVE[shortcut.action];
        const typing = focusBlocksCommands(this.doc) || (shortcut.action === 'copy' && selectsText(this.doc));
        const outsideShell = !this.doc.activeElement?.closest('.explorer-shell');
        if (native && (typing || outsideShell || !this.commands.attached)) {
            this.menu.native(native);
            return;
        }
        const refusal = this.refusal(pick);
        if (refusal !== null) {
            this.tell(refusal || NOT_AVAILABLE_NOW);
            return;
        }
        if (shortcut.action === 'newConnection') {
            this.newConnection();
            return;
        }
        if (shortcut.action === 'help' && !this.commands.attached) {
            this.showShortcutsAlone();
            return;
        }
        this.commands.run(shortcut, paneNumber);
    }

    /** On the connections page if it is up; else there, by the route that skips the first-run page. */
    private newConnection(): void {
        if (this.newConnections.answered) {
            this.newConnections.ask();
            return;
        }
        void this.router.navigate(['/s3-connections'],
            { queryParams: { openDialog: 'true', source: NEW_CONNECTION_FROM_MENU } });
    }

    private tell(summary: string): void {
        this.messages.add({ severity: 'info', summary, life: 4000 });
    }

    /** The explorer shell hosts the list; anywhere else this does, until it is closed. */
    private showShortcutsAlone(): void {
        if (!this.shortcutsAlone) {
            const ref = createComponent(ShortcutListComponent, { environmentInjector: this.injector });
            this.appRef.attachView(ref.hostView);
            this.doc.body.appendChild(ref.location.nativeElement);
            this.shortcutsAlone = ref;
            const watch = effect(() => {
                if (!this.shortcutList.visible()) {
                    watch.destroy();
                    ref.destroy();
                    this.shortcutsAlone = null;
                }
            }, { injector: this.injector, manualCleanup: true });
        }
        this.shortcutList.open();
    }
}
