import { KeyPlatform } from './key-platform';

export interface KeyChord {
    /** `KeyboardEvent.key`. A letter matches either case, or its physical key where the layout has no Latin letters. */
    key?: string;
    /** `KeyboardEvent.code`: on a Mac, Option+letter types a character instead of the letter. */
    code?: string;
    /** The character typed, whatever Shift it took. */
    char?: string;
    /** Ctrl, or Cmd on a Mac. */
    mod?: boolean;
    alt?: boolean;
    shift?: boolean;
    /** Only where the two-pane function keys are on. */
    paneKeys?: boolean;
    /** Only where the host has a menu bar (the desktop app); in a browser the browser owns it. */
    menuBar?: boolean;
}

export type CommandAction =
    'selectAll' | 'rename' | 'delete' | 'deleteForGood' | 'copy' | 'cut' | 'paste' | 'properties' | 'newFolder' | 'search' | 'help'
    | 'copyToPane' | 'moveToPane' | 'focusPane' | 'upload' | 'download' | 'refresh' | 'newConnection';

export type ListAction =
    'move' | 'jump' | 'expand' | 'open' | 'up' | 'tick' | 'tickRange' | 'clearTicks' | 'itemMenu';

export type ShortcutAction = CommandAction | ListAction;

export interface Refusals {
    unavailable?: string;
    count?: string;
    files?: string;
    root?: string;
    empty?: string;
    noScope?: string;
    noPane?: string;
    otherConnection?: string;
}

interface ShortcutBase {
    label: string;
    group: 'moving' | 'ticking' | 'actions';
    keys: Readonly<Record<KeyPlatform, readonly KeyChord[]>>;
    keysText?: string;
    /** Shown as its first and last key, joined by an ellipsis. */
    keysRange?: boolean;
}

export interface CommandShortcut extends ShortcutBase {
    action: CommandAction;
    kind: 'command';
    needsRows: boolean;
    refusals: Refusals;
}

export interface ListShortcut extends ShortcutBase {
    action: ListAction;
    kind: 'list';
}

export type Shortcut = CommandShortcut | ListShortcut;

const both = (...chords: KeyChord[]): Record<KeyPlatform, readonly KeyChord[]> => ({ mac: chords, other: chords });

export const SHORTCUTS: readonly Shortcut[] = [
    { action: 'move', kind: 'list', group: 'moving', label: 'Move the current row',
        keys: both({ key: 'ArrowUp' }, { key: 'ArrowDown' }, { key: 'Home' }, { key: 'End' },
            { key: 'PageUp' }, { key: 'PageDown' }) },
    { action: 'jump', kind: 'list', group: 'moving', label: 'Jump to a name',
        keys: both(), keysText: 'Type its first letters' },
    { action: 'expand', kind: 'list', group: 'moving', label: 'Open or close a folder (tree view)',
        keys: both({ key: 'ArrowRight' }, { key: 'ArrowLeft' }) },
    { action: 'open', kind: 'list', group: 'moving', label: 'Open',
        keys: both({ key: 'Enter' }) },
    { action: 'up', kind: 'list', group: 'moving', label: 'Up one folder',
        keys: both({ key: 'Backspace' }, { key: 'ArrowUp', alt: true }) },
    { action: 'focusPane', kind: 'command', group: 'moving', label: 'Go to pane 1–4', keysRange: true,
        keys: both(...[1, 2, 3, 4].map(n => ({ code: `Digit${n}`, alt: true }))), needsRows: false, refusals: {} },
    { action: 'tick', kind: 'list', group: 'ticking', label: 'Tick or untick',
        keys: both({ key: ' ' }) },
    { action: 'tickRange', kind: 'list', group: 'ticking', label: 'Move and tick',
        keys: both({ key: 'ArrowUp', shift: true }, { key: 'ArrowDown', shift: true }) },
    { action: 'selectAll', kind: 'command', group: 'ticking', label: 'Select all',
        keys: both({ key: 'a', mod: true }), needsRows: false, refusals: {} },
    { action: 'clearTicks', kind: 'list', group: 'ticking', label: 'Clear the ticks',
        keys: both({ key: 'Escape' }) },
    { action: 'rename', kind: 'command', group: 'actions', label: 'Rename',
        keys: both({ key: 'F2' }), needsRows: true,
        refusals: { unavailable: 'This connection cannot rename items.', count: 'Select one item to rename.' } },
    { action: 'delete', kind: 'command', group: 'actions', label: 'Delete',
        keys: { mac: [{ key: 'Delete' }, { key: 'Backspace', mod: true }, { key: 'F8', paneKeys: true }],
            other: [{ key: 'Delete' }, { key: 'F8', paneKeys: true }] },
        needsRows: true,
        refusals: { unavailable: 'This connection cannot delete items.',
            root: 'The top folder of a connection cannot be deleted.' } },
    // Only the desktop app has a disk to delete from past a bin, and it is the one with a menu bar.
    { action: 'deleteForGood', kind: 'command', group: 'actions', label: 'Delete permanently',
        keys: both({ key: 'Delete', shift: true, menuBar: true }), needsRows: true,
        refusals: { unavailable: 'Only items on This PC have a permanent delete of their own. Use Delete here.',
            root: 'The top folder of a connection cannot be deleted.' } },
    { action: 'copy', kind: 'command', group: 'actions', label: 'Copy',
        keys: both({ key: 'c', mod: true }), needsRows: true,
        refusals: { unavailable: 'This connection cannot copy items.',
            root: 'The top folder of a connection cannot be copied.' } },
    { action: 'cut', kind: 'command', group: 'actions', label: 'Cut',
        keys: both({ key: 'x', mod: true }), needsRows: true,
        refusals: { unavailable: 'This connection cannot move items.',
            root: 'The top folder of a connection cannot be moved.' } },
    { action: 'paste', kind: 'command', group: 'actions', label: 'Paste',
        keys: both({ key: 'v', mod: true }), needsRows: false,
        refusals: { empty: 'Copy or cut something first.', unavailable: 'What you copied cannot be pasted here.' } },
    { action: 'copyToPane', kind: 'command', group: 'actions', label: 'Copy to another pane',
        keys: both({ key: 'F5', paneKeys: true }), needsRows: true,
        refusals: { noPane: 'Open a second pane first.', unavailable: 'This connection cannot copy items.',
            root: 'The top folder of a connection cannot be copied.' } },
    { action: 'moveToPane', kind: 'command', group: 'actions', label: 'Move to another pane',
        keys: both({ key: 'F6', paneKeys: true }), needsRows: true,
        refusals: { noPane: 'Open a second pane first.', unavailable: 'This connection cannot move items.',
            root: 'The top folder of a connection cannot be moved.',
            otherConnection: "Items can't be moved to a different connection. Copy them instead, then delete the originals." } },
    { action: 'properties', kind: 'command', group: 'actions', label: 'Properties',
        keys: both({ key: 'Enter', alt: true }), needsRows: true,
        refusals: { unavailable: 'This connection has no properties to show.',
            count: 'Select one item to see its properties.', files: 'Properties are shown for files only.' } },
    { action: 'newFolder', kind: 'command', group: 'actions', label: 'New folder',
        keys: both({ code: 'KeyN', alt: true }, { key: 'F7', paneKeys: true }), needsRows: false, refusals: {} },
    { action: 'itemMenu', kind: 'list', group: 'actions', label: 'Item menu',
        keys: both({ key: 'F10', shift: true }, { key: 'ContextMenu' }) },
    { action: 'search', kind: 'command', group: 'actions', label: 'Search',
        keys: both({ char: '/' }), needsRows: false,
        refusals: { noScope: 'Choose a bucket first.', unavailable: 'This connection cannot be searched.' } },
    { action: 'refresh', kind: 'command', group: 'actions', label: 'Refresh',
        keys: both({ key: 'r', mod: true, menuBar: true }), needsRows: false, refusals: {} },
    { action: 'help', kind: 'command', group: 'actions', label: 'Keyboard shortcuts',
        keys: both({ char: '?' }), needsRows: false, refusals: {} },
    // Menu commands with no key: none has one that the apps people know agree on, and every
    // Ctrl+letter left is a browser's.
    { action: 'upload', kind: 'command', group: 'actions', label: 'Upload…',
        keys: both(), needsRows: false, refusals: {} },
    { action: 'download', kind: 'command', group: 'actions', label: 'Download',
        keys: both(), needsRows: true, refusals: { unavailable: 'This connection cannot download items.' } },
    { action: 'newConnection', kind: 'command', group: 'actions', label: 'New connection…',
        keys: both(), needsRows: false, refusals: {} },
];

const LETTER = /^[a-z]$/i;

export function shortcutFor(action: ShortcutAction): Shortcut {
    return SHORTCUTS.find(s => s.action === action)!;
}

export function commandShortcut(action: CommandAction): CommandShortcut {
    return SHORTCUTS.find((s): s is CommandShortcut => s.kind === 'command' && s.action === action)!;
}

/** `menuBar`: the host has a menu bar of its own (`MENU_BAR`), so the keys only a browser keeps are free. */
export function chordsFor(shortcut: Shortcut, platform: KeyPlatform, paneKeys: boolean, menuBar = false): readonly KeyChord[] {
    return shortcut.keys[platform].filter(chord => (paneKeys || !chord.paneKeys) && (menuBar || !chord.menuBar));
}

export function matchCommand(event: KeyboardEvent, platform: KeyPlatform, paneKeys: boolean,
                             menuBar = false): CommandShortcut | null {
    return SHORTCUTS.find((s): s is CommandShortcut => s.kind === 'command'
        && chordsFor(s, platform, paneKeys, menuBar).some(chord => matchesChord(event, chord, platform))) ?? null;
}

/** Whether `event` is one of the keys shown for `action`. */
export function matchesShortcut(event: KeyboardEvent, action: ShortcutAction, platform: KeyPlatform, paneKeys: boolean,
                                menuBar = false): boolean {
    return chordsFor(shortcutFor(action), platform, paneKeys, menuBar).some(chord => matchesChord(event, chord, platform));
}

function matchesChord(event: KeyboardEvent, chord: KeyChord, platform: KeyPlatform): boolean {
    // AltGr on Windows also sets ctrlKey and altKey.
    const altGr = platform !== 'mac' && event.getModifierState('AltGraph');
    const mod = platform === 'mac' ? event.metaKey : event.ctrlKey;
    const otherMod = platform === 'mac' ? event.ctrlKey : event.metaKey;
    if (chord.char !== undefined) {
        return event.key === chord.char && (altGr || (!mod && !otherMod && !event.altKey));
    }
    if (altGr || otherMod || mod !== !!chord.mod || event.altKey !== !!chord.alt || event.shiftKey !== !!chord.shift) {
        return false;
    }
    if (chord.code !== undefined) {
        return event.code === chord.code;
    }
    if (!LETTER.test(chord.key!)) {
        return event.key === chord.key;
    }
    return LETTER.test(event.key)
        ? event.key.toLowerCase() === chord.key!.toLowerCase()
        : event.code === `Key${chord.key!.toUpperCase()}`;
}

const KEY_NAMES: Record<string, string> = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', ' ': 'Space',
    PageUp: 'Page Up', PageDown: 'Page Down', Escape: 'Esc', ContextMenu: 'Menu',
};

const MAC_KEY_NAMES: Record<string, string> = { Enter: '↩', Backspace: '⌫', Delete: '⌦' };

function keyName(key: string, platform: KeyPlatform): string {
    return (platform === 'mac' ? MAC_KEY_NAMES[key] : undefined)
        ?? KEY_NAMES[key]
        ?? (LETTER.test(key) ? key.toUpperCase() : key);
}

export function formatChord(chord: KeyChord, platform: KeyPlatform): string {
    const name = chord.char ?? (chord.code ? chord.code.replace(/^(Key|Digit)/, '') : keyName(chord.key!, platform));
    if (platform === 'mac') {
        return `${chord.mod ? '⌘' : ''}${chord.alt ? '⌥' : ''}${chord.shift ? '⇧' : ''}${name}`;
    }
    return [chord.mod && 'Ctrl', chord.alt && 'Alt', chord.shift && 'Shift', name].filter(Boolean).join('+');
}

export function formatShortcut(action: ShortcutAction, platform: KeyPlatform, paneKeys: boolean, menuBar = false): string {
    const shortcut = shortcutFor(action);
    const chords = chordsFor(shortcut, platform, paneKeys, menuBar).map(chord => formatChord(chord, platform));
    if (shortcut.keysRange) {
        return `${chords[0]} … ${chords[chords.length - 1]}`;
    }
    return shortcut.keysText ?? chords.join(', ');
}
