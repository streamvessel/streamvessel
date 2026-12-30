import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { AppMenuEntry, CHECK_FOR_UPDATES_COMMAND, Channels } from '../shared/ipc-channels';
import { buildMenuTemplate, registerMenuHandlers } from './menu';

const ENTRIES: AppMenuEntry[] = [
    { menu: 'file', id: 'rename', label: 'Rename', accelerator: 'F2' },
    { menu: 'edit', id: 'copy', label: 'Copy', accelerator: 'Ctrl+C' },
    { menu: 'edit', separator: true },
    { menu: 'help', id: 'help', label: 'Keyboard shortcuts', accelerator: '?' },
];

const labels = (template: any[]) => template.map(m => m.label ?? m.role);
const sub = (template: any[], label: string) => template.find(m => m.label === label).submenu as any[];

describe('buildMenuTemplate', () => {
    const send = () => undefined;

    it('gives Windows and Linux File, Edit, View and Help with mnemonics', () => {
        const t = buildMenuTemplate({ platform: 'win32', isPackaged: true, entries: ENTRIES, send });
        assert.deepEqual(labels(t), ['&File', '&Edit', '&View', '&Help']);
    });

    it('shows accelerators on Windows without registering them', () => {
        const t = buildMenuTemplate({ platform: 'win32', isPackaged: true, entries: ENTRIES, send });
        const rename = sub(t, '&File').find(i => i.id === 'rename');
        assert.equal(rename.accelerator, 'F2');
        assert.equal(rename.registerAccelerator, false);
    });

    it('registers accelerators on a Mac', () => {
        const t = buildMenuTemplate({ platform: 'darwin', isPackaged: true, entries: ENTRIES, send });
        const copy = sub(t, 'Edit').find(i => i.id === 'copy');
        assert.equal(copy.accelerator, 'Ctrl+C');
        assert.equal(copy.registerAccelerator, undefined);
    });

    it('gives a Mac the app menu and the Window menu', () => {
        const t = buildMenuTemplate({ platform: 'darwin', isPackaged: true, entries: ENTRIES, send });
        assert.deepEqual(labels(t), ['appMenu', 'File', 'Edit', 'View', 'windowMenu', 'Help']);
    });

    it('names the app in a Mac\'s app menu as people read it', () => {
        const t = buildMenuTemplate({ platform: 'darwin', isPackaged: true, entries: [], send, appName: 'Stream Vessel Community' });
        const items = t[0].submenu as { label?: string }[];
        assert.deepEqual(items.filter(i => i.label).map(i => i.label),
            ['About Stream Vessel Community', 'Hide Stream Vessel Community', 'Quit Stream Vessel Community']);
    });

    it('puts the native edit menu on a Mac before the page sends its entries', () => {
        const t = buildMenuTemplate({ platform: 'darwin', isPackaged: true, entries: [], send });
        assert.ok(t.some(m => m.role === 'editMenu'));
    });

    it('starts Edit with Undo and Redo on a Mac', () => {
        const t = buildMenuTemplate({ platform: 'darwin', isPackaged: true, entries: ENTRIES, send });
        assert.deepEqual(sub(t, 'Edit').slice(0, 3).map(i => i.role ?? i.type), ['undo', 'redo', 'separator']);
    });

    it('leaves Undo and Redo out on Windows and Linux, where they do nothing in the explorer', () => {
        for (const platform of ['win32', 'linux'] as const) {
            const t = buildMenuTemplate({ platform, isPackaged: true, entries: ENTRIES, send });
            assert.ok(!sub(t, '&Edit').some(i => i.role === 'undo' || i.role === 'redo'));
            assert.equal(sub(t, '&Edit')[0].id, 'copy');
        }
    });

    it('ends File with Exit on Windows', () => {
        const t = buildMenuTemplate({ platform: 'win32', isPackaged: true, entries: ENTRIES, send });
        assert.equal(sub(t, '&File').at(-1).role, 'quit');
    });

    it('adds Reload and DevTools to View only when unpacked', () => {
        const packaged = buildMenuTemplate({ platform: 'win32', isPackaged: true, entries: ENTRIES, send });
        const unpacked = buildMenuTemplate({ platform: 'win32', isPackaged: false, entries: ENTRIES, send });
        assert.ok(!sub(packaged, '&View').some(i => i.role === 'toggleDevTools'));
        assert.ok(sub(unpacked, '&View').some(i => i.role === 'toggleDevTools'));
    });

    it('puts Check for Updates in Help, the page\'s entries above it, and sends its command', () => {
        const sent: string[] = [];
        const t = buildMenuTemplate({ platform: 'win32', isPackaged: true, entries: ENTRIES, send: id => sent.push(id) });
        const help = sub(t, '&Help');
        assert.deepEqual(help.map(i => i.id ?? i.role ?? i.type), ['help', 'separator', CHECK_FOR_UPDATES_COMMAND, 'separator', 'about']);
        help.find(i => i.id === CHECK_FOR_UPDATES_COMMAND).click();
        assert.deepEqual(sent, [CHECK_FOR_UPDATES_COMMAND]);
        // Before the explorer sets any entries, it stands alone.
        assert.deepEqual(sub(buildMenuTemplate({ platform: 'win32', isPackaged: true, entries: [], send }), '&Help')
            .map(i => i.id ?? i.role ?? i.type), [CHECK_FOR_UPDATES_COMMAND, 'separator', 'about']);
    });

    it('ends Help with About, under the app\'s name, on Windows and Linux only', () => {
        for (const platform of ['win32', 'linux'] as const) {
            const help = sub(buildMenuTemplate({ platform, isPackaged: true, entries: [], send, appName: 'Stream Vessel Community' }), '&Help');
            assert.equal(help.at(-1).role, 'about');
            assert.equal(help.at(-1).label, '&About Stream Vessel Community');
        }
        const mac = buildMenuTemplate({ platform: 'darwin', isPackaged: true, entries: ENTRIES, send });
        assert.ok(!sub(mac, 'Help').some(i => i.role === 'about'));
    });

    it('keeps the dev Reload off Ctrl+R, which is Refresh', () => {
        const unpacked = buildMenuTemplate({ platform: 'win32', isPackaged: false, entries: ENTRIES, send });
        assert.equal(sub(unpacked, '&View').find(i => i.role === 'reload').accelerator, 'CmdOrCtrl+Shift+R');
    });

    it('turns separators into menu separators', () => {
        const t = buildMenuTemplate({ platform: 'win32', isPackaged: true, entries: ENTRIES, send });
        assert.ok(sub(t, '&Edit').some(i => i.type === 'separator'));
    });

    it('sends the entry id when clicked', () => {
        const sent: string[] = [];
        const t = buildMenuTemplate({ platform: 'win32', isPackaged: true, entries: ENTRIES, send: id => sent.push(id) });
        sub(t, '&File').find(i => i.id === 'rename').click();
        assert.deepEqual(sent, ['rename']);
    });
});

class FakeIpcMain {
    listeners = new Map<string, (event: any, ...args: any[]) => void>();
    on(channel: string, fn: (event: any, ...args: any[]) => void) { this.listeners.set(channel, fn); }
}

describe('registerMenuHandlers', () => {
    let ipcMain: FakeIpcMain;
    let set: any[][];
    // Stands in for Electron's menu: items found by id across the submenus, as getMenuItemById does.
    let built: any;
    const Menu = {
        buildFromTemplate: (template: any[]) => ({
            template,
            getMenuItemById: (id: string) => template.flatMap(m => m.submenu ?? []).find((i: any) => i.id === id) ?? null,
        }),
        setApplicationMenu: (menu: any) => { built = menu; set.push(menu.template); },
    };
    const item = (id: string) => built.getMenuItemById(id);
    const sentToWindow: unknown[][] = [];
    const pageContents = { send: (...a: unknown[]) => sentToWindow.push(a) };
    const sentToOther: unknown[][] = [];
    const otherWindow = { webContents: { send: (...a: unknown[]) => sentToOther.push(a) } };
    let windows: any[];
    let focusedWindow: any;
    const BrowserWindow = { getAllWindows: () => windows, getFocusedWindow: () => focusedWindow };
    let focused: any;
    let opened: number;
    const edits = (calls: string[], name: string) => ({
        copy: () => calls.push(`${name}:copy`), cut: () => calls.push(`${name}:cut`),
        paste: () => calls.push(`${name}:paste`), selectAll: () => calls.push(`${name}:selectAll`),
    });

    beforeEach(() => {
        ipcMain = new FakeIpcMain();
        set = [];
        focused = null;
        opened = 0;
        windows = [{ webContents: pageContents }];
        focusedWindow = null;
        sentToOther.length = 0;
        registerMenuHandlers({ ipc: ipcMain as any, Menu: Menu as any, BrowserWindow: BrowserWindow as any,
            focusedWebContents: () => focused, platform: 'win32', isPackaged: true, openWindow: () => { opened++; } });
    });

    it('sets a menu at once', () => {
        assert.equal(set.length, 1);
    });

    it('rebuilds the menu with the entries the page sends', () => {
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        assert.equal(set.length, 2);
        assert.ok(sub(set[1], '&File').some(i => i.id === 'rename'));
    });

    it('sends a click to the window', () => {
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        sub(set[1], '&File').find(i => i.id === 'rename').click();
        assert.deepEqual(sentToWindow.at(-1), [Channels.MenuCommand, 'rename']);
    });

    it('sends a click only to the window it was picked in, never to every window', () => {
        windows = [{ webContents: pageContents }, otherWindow];
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        const before = sentToWindow.length;
        sub(set[1], '&File').find(i => i.id === 'rename').click(undefined, otherWindow);
        assert.deepEqual(sentToOther, [[Channels.MenuCommand, 'rename']]);
        assert.equal(sentToWindow.length, before);
    });

    it('sends a click to the focused window when Electron names none', () => {
        windows = [{ webContents: pageContents }, otherWindow];
        focusedWindow = otherWindow;
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        const before = sentToWindow.length;
        sub(set[1], '&File').find(i => i.id === 'rename').click();
        assert.deepEqual(sentToOther, [[Channels.MenuCommand, 'rename']]);
        assert.equal(sentToWindow.length, before);
    });

    it('sends nothing when several windows are open and none is focused', () => {
        windows = [{ webContents: pageContents }, otherWindow];
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        const before = sentToWindow.length;
        sub(set[1], '&File').find(i => i.id === 'rename').click();
        assert.equal(sentToWindow.length, before);
        assert.deepEqual(sentToOther, []);
    });

    it('opens a window for a pick made with none open, and hands it over once the page listens', () => {
        windows = [];
        item(CHECK_FOR_UPDATES_COMMAND).click();
        assert.equal(opened, 1);
        const sent: unknown[][] = [];
        const sender = { send: (...a: unknown[]) => sent.push(a) };
        ipcMain.listeners.get(Channels.MenuSet)!({ sender }, ENTRIES);
        ipcMain.listeners.get(Channels.MenuSet)!({ sender }, ENTRIES);
        assert.deepEqual(sent, [[Channels.MenuCommand, CHECK_FOR_UPDATES_COMMAND]], 'once');
    });

    it('opens no window for a copy with none open', () => {
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        windows = [];
        item('copy').click();
        assert.equal(opened, 0);
    });

    it('copies in focused DevTools without asking the page', () => {
        const calls: string[] = [];
        focused = edits(calls, 'devtools');
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        const before = sentToWindow.length;
        sub(set[1], '&Edit').find(i => i.id === 'copy').click();
        assert.deepEqual(calls, ['devtools:copy']);
        assert.equal(sentToWindow.length, before);
    });

    it('asks the page about a copy when the page has focus', () => {
        focused = pageContents;
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        sub(set[1], '&Edit').find(i => i.id === 'copy').click();
        assert.deepEqual(sentToWindow.at(-1), [Channels.MenuCommand, 'copy']);
    });

    it('runs a native edit action on the focused contents, such as DevTools', () => {
        const calls: string[] = [];
        focused = edits(calls, 'devtools');
        ipcMain.listeners.get(Channels.MenuNative)!({ sender: edits(calls, 'page') }, 'paste');
        assert.deepEqual(calls, ['devtools:paste']);
    });

    it('runs a native edit action on the sender when nothing has focus', () => {
        const calls: string[] = [];
        ipcMain.listeners.get(Channels.MenuNative)!({ sender: edits(calls, 'page') }, 'paste');
        assert.deepEqual(calls, ['page:paste']);
    });

    it('ignores entries that are not a list', () => {
        for (const payload of [undefined, null, 'copy', { menu: 'file', id: 'x', label: 'X' }]) {
            assert.doesNotThrow(() => ipcMain.listeners.get(Channels.MenuSet)!({}, payload));
        }
        assert.equal(set.length, 1);
    });

    it('drops malformed entries and keeps the valid ones', () => {
        ipcMain.listeners.get(Channels.MenuSet)!({}, [
            ...ENTRIES,
            { menu: 'tools', id: 'x', label: 'X' },
            { menu: 'file', id: 7, label: 'Seven' },
            { menu: 'file', id: 'nolabel' },
            { menu: 'file', id: 'badkey', label: 'Bad key', accelerator: 5 },
            { menu: 'file', separator: 'yes' },
            null,
            'rename',
        ]);
        assert.equal(set.length, 2);
        const file = sub(set[1], '&File');
        assert.deepEqual(file.filter(i => i.id).map(i => i.id), ['rename']);
        assert.ok(sub(set[1], '&Edit').some(i => i.id === 'copy'));
        assert.ok(sub(set[1], '&Help').some(i => i.id === 'help'));
    });

    it('greys out the entries the page says cannot run, without rebuilding the menu', () => {
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        ipcMain.listeners.get(Channels.MenuState)!({}, { rename: false, copy: true });
        assert.equal(set.length, 2);
        assert.equal(item('rename').enabled, false);
        assert.equal(item('copy').enabled, true);
        ipcMain.listeners.get(Channels.MenuState)!({}, { rename: true });
        assert.equal(item('rename').enabled, true);
    });

    it('keeps the state through a rebuild of the entries', () => {
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        ipcMain.listeners.get(Channels.MenuState)!({}, { rename: false });
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        assert.equal(item('rename').enabled, false);
        assert.equal(item('help').enabled, true);
    });

    it('never greys out an item the page did not send, nor takes a value that is not a boolean', () => {
        ipcMain.listeners.get(Channels.MenuSet)!({}, ENTRIES);
        for (const payload of [undefined, null, 'rename', ['rename'], { [CHECK_FOR_UPDATES_COMMAND]: false, rename: 'no' }]) {
            assert.doesNotThrow(() => ipcMain.listeners.get(Channels.MenuState)!({}, payload));
        }
        assert.equal(item(CHECK_FOR_UPDATES_COMMAND).enabled, undefined);
        assert.equal(item('rename').enabled, true);
    });

    it('ignores a native action it does not know', () => {
        const sender = { reload: () => assert.fail('must not run') };
        ipcMain.listeners.get(Channels.MenuNative)!({ sender }, 'reload');
    });
});
