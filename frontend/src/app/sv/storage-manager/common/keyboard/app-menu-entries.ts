import { AppMenuEntry } from '../../../../service/runtime/app-menu';
import { KeyPlatform } from './key-platform';
import { chordsFor, CommandAction, commandShortcut, KeyChord } from './shortcuts';

type Layout = readonly (CommandAction | '-')[];

const LAYOUT: Readonly<Record<AppMenuEntry['menu'], Layout>> = {
    file: ['newConnection', '-', 'upload', 'download', '-', 'newFolder', 'rename', 'delete', 'deleteForGood', 'properties'],
    edit: ['cut', 'copy', 'paste', '-', 'selectAll', '-', 'copyToPane', 'moveToPane'],
    view: ['refresh', 'search', '-', 'focusPane'],
    help: ['help'],
};

const MAC_ACCELERATED: ReadonlySet<CommandAction> = new Set<CommandAction>(['copy', 'cut', 'paste', 'selectAll']);

const ARROWS: Record<string, string> = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' };

export function menuAccelerator(chord: KeyChord, platform: KeyPlatform): string {
    const key = chord.char
        ?? chord.code?.replace(/^(Key|Digit)/, '')
        ?? ARROWS[chord.key!]
        ?? (chord.key!.length === 1 ? chord.key!.toUpperCase() : chord.key!);
    return [chord.mod && (platform === 'mac' ? 'Cmd' : 'Ctrl'), chord.alt && 'Alt', chord.shift && 'Shift', key]
        .filter(Boolean).join('+');
}

function shownChord(action: CommandAction, chords: readonly KeyChord[], platform: KeyPlatform): KeyChord | undefined {
    if (platform !== 'mac') {
        return chords[0];
    }
    return MAC_ACCELERATED.has(action) ? chords.find(chord => chord.mod) : undefined;
}

export function menuEntries(platform: KeyPlatform, paneKeys: boolean): AppMenuEntry[] {
    const accelerator = (action: CommandAction, chords: readonly KeyChord[]) => {
        const chord = shownChord(action, chords, platform);
        return chord && menuAccelerator(chord, platform);
    };

    return (Object.keys(LAYOUT) as AppMenuEntry['menu'][]).flatMap(menu => LAYOUT[menu].flatMap((action): AppMenuEntry[] => {
        if (action === '-') {
            return [{ menu, separator: true }];
        }
        const shortcut = commandShortcut(action);
        // Only a host with a menu bar has entries at all, so its keys are all free.
        const chords = chordsFor(shortcut, platform, paneKeys, true);
        if (action === 'focusPane') {
            return chords.map((chord, i) => ({
                menu, id: `focusPane:${i + 1}`, label: `Go to pane ${i + 1}`, accelerator: accelerator(action, [chord]),
            }));
        }
        return [{ menu, id: action, label: shortcut.label, accelerator: accelerator(action, chords) }];
    }));
}
