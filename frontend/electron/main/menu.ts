import type { MenuItemConstructorOptions } from 'electron';
import { DEFAULT_DISPLAY_NAME } from './app-identity';
import { AppMenuEntry, AppMenuName, AppMenuState, CHECK_FOR_UPDATES_COMMAND, Channels, NativeEditRole } from '../shared/ipc-channels';
import type { IpcRegistrar } from './ipc/caller';

const NATIVE_ROLES: readonly NativeEditRole[] = ['copy', 'cut', 'paste', 'selectAll'];

const MENUS: readonly AppMenuName[] = ['file', 'edit', 'view', 'help'];

const TITLES: Record<AppMenuName, string> = { file: 'File', edit: 'Edit', view: 'View', help: 'Help' };

/** The window a menu item was picked in, as Electron hands it to `click`. */
export interface WindowLike {
    webContents: { send(channel: string, ...args: unknown[]): void };
}

interface TemplateOptions {
    platform: NodeJS.Platform;
    isPackaged: boolean;
    entries: readonly AppMenuEntry[];
    send: (id: string, window?: WindowLike) => void;
    /** As About names it. */
    appName?: string;
    /** The page's last word on which entries can run; an entry it has not named is enabled. */
    enabled?: Readonly<AppMenuState>;
}

export function buildMenuTemplate({ platform, isPackaged, entries, send, enabled = {}, appName = DEFAULT_DISPLAY_NAME }: TemplateOptions): MenuItemConstructorOptions[] {
    const mac = platform === 'darwin';
    // Electron types the window as a BaseWindow; a menu only ever opens over a BrowserWindow.
    const sends = (id: string): MenuItemConstructorOptions['click'] =>
        (_item, window) => send(id, window as unknown as WindowLike | undefined);
    const title = (name: AppMenuName) => mac ? TITLES[name] : `&${TITLES[name]}`;
    const items = (name: AppMenuName): MenuItemConstructorOptions[] => entries
        .filter(entry => entry.menu === name)
        .map((entry): MenuItemConstructorOptions => 'separator' in entry
            ? { type: 'separator' }
            : {
                id: entry.id,
                label: entry.label,
                accelerator: entry.accelerator,
                enabled: enabled[entry.id] ?? true,
                ...(mac ? {} : { registerAccelerator: false }),
                click: sends(entry.id),
            });
    const edit = items('edit');
    // Reload moves off Ctrl+R, which is the explorer's Refresh; a registered key would take it first.
    const developer: MenuItemConstructorOptions[] = isPackaged
        ? []
        : [{ type: 'separator' }, { role: 'reload', accelerator: 'CmdOrCtrl+Shift+R' }, { role: 'toggleDevTools' }];

    const fileMenu: MenuItemConstructorOptions =
        { label: title('file'), submenu: [...items('file'), { type: 'separator' }, mac ? { role: 'close' } : { role: 'quit', label: 'E&xit' }] };
    // Undo and Redo reach only a text field, which takes Ctrl+Z itself; on Windows and Linux they
    // sat over the explorer doing nothing. A Mac keeps them, where Cmd+Z needs the menu's item.
    const undo: MenuItemConstructorOptions[] = mac ? [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }] : [];
    const editMenu: MenuItemConstructorOptions = edit.length
        ? { label: title('edit'), submenu: [...undo, ...edit] }
        : { role: 'editMenu' };
    const viewMenu: MenuItemConstructorOptions = { label: title('view'), submenu: [...items('view'), ...developer] };
    const help = items('help');
    // The app's own, so it is there before the explorer has set any entries.
    const checkForUpdates: MenuItemConstructorOptions =
        { id: CHECK_FOR_UPDATES_COMMAND, label: 'Check for Updates…', click: sends(CHECK_FOR_UPDATES_COMMAND) };
    // A Mac has About in the app menu; elsewhere Electron's role draws a box with the name and
    // version (main.ts sets what it shows), there before the page has sent anything.
    const about: MenuItemConstructorOptions[] = mac ? [] : [{ type: 'separator' }, { role: 'about', label: `&About ${appName}` }];
    const helpMenu: MenuItemConstructorOptions =
        { label: title('help'), submenu: [...help, ...(help.length ? [{ type: 'separator' as const }] : []), checkForUpdates, ...about] };

    // The role's own items, written out for their labels: Electron would name the app by the
    // package name.
    const appMenu: MenuItemConstructorOptions = { role: 'appMenu', submenu: [
        { role: 'about', label: `About ${appName}` },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: `Hide ${appName}` },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: `Quit ${appName}` },
    ] };

    return mac
        ? [appMenu, fileMenu, editMenu, viewMenu, { role: 'windowMenu' }, helpMenu]
        : [fileMenu, editMenu, viewMenu, helpMenu];
}

function isEntry(value: unknown): value is AppMenuEntry {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const entry = value as Record<string, unknown>;
    if (!MENUS.includes(entry['menu'] as AppMenuName)) {
        return false;
    }
    if (entry['separator'] === true) {
        return true;
    }
    return typeof entry['id'] === 'string'
        && typeof entry['label'] === 'string'
        && (entry['accelerator'] === undefined || typeof entry['accelerator'] === 'string');
}

function isNativeRole(value: unknown): value is NativeEditRole {
    return NATIVE_ROLES.includes(value as NativeEditRole);
}

type WebContentsLike = Record<NativeEditRole, () => void>;

interface MenuLike {
    getMenuItemById(id: string): { enabled: boolean } | null;
}

interface MenuDeps {
    ipc: Pick<IpcRegistrar, 'on'>;
    Menu: { buildFromTemplate(template: MenuItemConstructorOptions[]): MenuLike; setApplicationMenu(menu: MenuLike): void };
    BrowserWindow: { getAllWindows(): WindowLike[]; getFocusedWindow(): WindowLike | null };
    focusedWebContents: () => WebContentsLike | null;
    platform: NodeJS.Platform;
    isPackaged: boolean;
    appName?: string;
    /** Opens the app's window for an item picked with none open, as a Mac's menu bar allows. */
    openWindow: () => void;
}

export function registerMenuHandlers({ ipc, Menu, BrowserWindow, focusedWebContents, platform, isPackaged, appName, openWindow }: MenuDeps): void {
    // To the one window the item was picked in, never every window: with two open, a
    // broadcast would rename or delete in both.
    let waiting: string | null = null;
    const send = (id: string, picked?: WindowLike) => {
        const windows = BrowserWindow.getAllWindows();
        const focused = focusedWebContents();
        if (focused && isNativeRole(id) && !windows.some(win => win.webContents === (focused as object))) {
            focused[id]();
            return;
        }
        if (!windows.length) {
            // Nothing to copy from or paste into; anything else waits for the new window's page.
            if (!isNativeRole(id)) {
                waiting = id;
                openWindow();
            }
            return;
        }
        const target = picked ?? BrowserWindow.getFocusedWindow() ?? (windows.length === 1 ? windows[0] : null);
        target?.webContents.send(Channels.MenuCommand, id);
    };
    let ids = new Set<string>();
    const enabled: AppMenuState = {};
    let menu: MenuLike | null = null;
    const apply = (entries: readonly AppMenuEntry[]) => {
        ids = new Set(entries.flatMap(entry => 'id' in entry ? [entry.id] : []));
        menu = Menu.buildFromTemplate(buildMenuTemplate({ platform, isPackaged, entries, send, enabled, appName }));
        Menu.setApplicationMenu(menu);
    };

    apply([]);
    ipc.on(Channels.MenuSet, (event, entries: unknown) => {
        if (Array.isArray(entries)) {
            apply(entries.filter(isEntry));
        }
        // The page sends its entries as it starts to listen, so it hears what was picked before.
        if (waiting !== null) {
            event.sender.send(Channels.MenuCommand, waiting);
            waiting = null;
        }
    });
    // In place, never by rebuilding: a rebuild closes a menu the user has open, and the state
    // changes with every selection. Only the page's own entries: never Exit or Check for Updates.
    ipc.on(Channels.MenuState, (_event, state: unknown) => {
        if (typeof state !== 'object' || state === null || Array.isArray(state)) {
            return;
        }
        for (const [id, value] of Object.entries(state)) {
            if (typeof value !== 'boolean' || !ids.has(id)) {
                continue;
            }
            enabled[id] = value;
            const item = menu?.getMenuItemById(id);
            if (item) {
                item.enabled = value;
            }
        }
    });
    ipc.on(Channels.MenuNative, (event, role: unknown) => {
        if (isNativeRole(role)) {
            (focusedWebContents() ?? event.sender)[role]();
        }
    });
}
