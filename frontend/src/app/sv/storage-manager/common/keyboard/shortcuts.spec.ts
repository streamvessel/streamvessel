import { detectPlatform, KeyPlatform } from './key-platform';
import { formatShortcut, matchCommand, SHORTCUTS, formatChord, shortcutFor } from './shortcuts';

function key(init: KeyboardEventInit): KeyboardEvent {
    return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
}

function action(init: KeyboardEventInit, platform: KeyPlatform = 'other', paneKeys = false): string | null {
    return matchCommand(key(init), platform, paneKeys)?.action ?? null;
}

describe('shortcuts', () => {

    describe('matchCommand', () => {
        it('takes Ctrl elsewhere and Cmd on a Mac, never the other one', () => {
            expect(action({ key: 'c', code: 'KeyC', ctrlKey: true })).toBe('copy');
            expect(action({ key: 'c', code: 'KeyC', metaKey: true }, 'mac')).toBe('copy');
            expect(action({ key: 'c', code: 'KeyC', ctrlKey: true }, 'mac')).toBeNull();
            expect(action({ key: 'c', code: 'KeyC', metaKey: true })).toBeNull();
        });

        it('needs the exact modifiers', () => {
            expect(action({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true })).toBeNull();
            expect(action({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: true })).toBeNull();
            expect(action({ key: 'F2', shiftKey: true })).toBeNull();
            expect(action({ key: 'Delete', ctrlKey: true })).toBeNull();
        });

        it('finds a Ctrl letter by its physical key on a layout without Latin letters', () => {
            expect(action({ key: 'с', code: 'KeyC', ctrlKey: true })).toBe('copy');
            expect(action({ key: 'м', code: 'KeyV', ctrlKey: true })).toBe('paste');
        });

        it('finds Alt+N by the physical key, as a Mac types a character with Option', () => {
            expect(action({ key: 'Dead', code: 'KeyN', altKey: true }, 'mac')).toBe('newFolder');
            expect(action({ key: 'n', code: 'KeyN', altKey: true })).toBe('newFolder');
            expect(action({ key: 'n', code: 'KeyB', altKey: true })).toBeNull();
        });

        it('finds / by the character, whatever Shift it took', () => {
            expect(action({ key: '/', code: 'Slash' })).toBe('search');
            expect(action({ key: '/', code: 'Digit7', shiftKey: true })).toBe('search');
            expect(action({ key: '/', code: 'Slash', ctrlKey: true })).toBeNull();
        });

        it('lets AltGr type a character, and does not take it for a shortcut', () => {
            expect(action({ key: '/', ctrlKey: true, altKey: true, modifierAltGraph: true })).toBe('search');
            expect(action({ key: '/', modifierAltGraph: true })).toBe('search');
            expect(action({ key: 'ń', code: 'KeyN', ctrlKey: true, altKey: true, modifierAltGraph: true })).toBeNull();
            expect(action({ key: 'ć', code: 'KeyC', ctrlKey: true, altKey: true, modifierAltGraph: true })).toBeNull();
        });

        it('ignores AltGraph on a Mac, where Option may be reported as it', () => {
            expect(action({ key: 'Dead', code: 'KeyN', altKey: true, modifierAltGraph: true }, 'mac')).toBe('newFolder');
        });

        it('knows the action keys', () => {
            expect(action({ key: 'F2' })).toBe('rename');
            expect(action({ key: 'Delete' })).toBe('delete');
            expect(action({ key: 'x', code: 'KeyX', ctrlKey: true })).toBe('cut');
            expect(action({ key: 'v', code: 'KeyV', ctrlKey: true })).toBe('paste');
            expect(action({ key: 'a', code: 'KeyA', ctrlKey: true })).toBe('selectAll');
            expect(action({ key: 'Enter', altKey: true })).toBe('properties');
        });

        it('refreshes with Ctrl+R, or Cmd+R on a Mac, only where the host has a menu bar', () => {
            const refresh = (init: KeyboardEventInit, platform: KeyPlatform = 'other') =>
                matchCommand(key(init), platform, false, true)?.action ?? null;
            expect(refresh({ key: 'r', code: 'KeyR', ctrlKey: true })).toBe('refresh');
            expect(refresh({ key: 'r', code: 'KeyR', metaKey: true }, 'mac')).toBe('refresh');
            // A browser tab and the extension keep Ctrl+R to reload the page.
            expect(action({ key: 'r', code: 'KeyR', ctrlKey: true })).toBeNull();
        });

        it('deletes with Cmd+Backspace on a Mac only', () => {
            expect(action({ key: 'Backspace', metaKey: true }, 'mac')).toBe('delete');
            expect(action({ key: 'Delete' }, 'mac')).toBe('delete');
            expect(action({ key: 'Backspace', ctrlKey: true })).toBeNull();
        });

        it('leaves list keys and plain typing to the list', () => {
            expect(action({ key: 'ArrowDown' })).toBeNull();
            expect(action({ key: 'Enter' })).toBeNull();
            expect(action({ key: 'Backspace' })).toBeNull();
            expect(action({ key: 'c', code: 'KeyC' })).toBeNull();
            expect(action({ key: ' ' })).toBeNull();
        });
    });

    describe('help', () => {
        it('matches ? by the character typed, whatever Shift it took', () => {
            const init = { key: '?', code: 'Slash', shiftKey: true };
            expect(action(init)).toBe('help');
            expect(action(init, 'mac')).toBe('help');
        });

        it('lists ? among the actions', () => {
            expect(formatShortcut('help', 'other', false)).toBe('?');
            expect(shortcutFor('help').group).toBe('actions');
        });
    });

    describe('two-pane keys', () => {
        it('takes F5 and F6 only where the pane keys are on', () => {
            expect(action({ key: 'F5' }, 'other', true)).toBe('copyToPane');
            expect(action({ key: 'F6' }, 'other', true)).toBe('moveToPane');
            expect(action({ key: 'F5' }, 'mac', true)).toBe('copyToPane');
            expect(action({ key: 'F5' })).toBeNull();
            expect(action({ key: 'F6' })).toBeNull();
        });

        it('adds F7 to New folder and F8 to Delete, which keep their own keys', () => {
            expect(action({ key: 'F7' }, 'other', true)).toBe('newFolder');
            expect(action({ key: 'F8' }, 'other', true)).toBe('delete');
            expect(action({ key: 'F8' }, 'mac', true)).toBe('delete');
            expect(action({ key: 'F7' })).toBeNull();
            expect(action({ key: 'F8' })).toBeNull();
            expect(action({ key: 'n', code: 'KeyN', altKey: true })).toBe('newFolder');
            expect(action({ key: 'Delete' })).toBe('delete');
        });

        it('finds Alt+digit by the physical key, with or without the pane keys', () => {
            const option2 = { key: '™', code: 'Digit2', altKey: true };
            expect(action(option2, 'mac')).toBe('focusPane');
            expect(action(option2, 'other')).toBe('focusPane');
            expect(action(option2, 'other', true)).toBe('focusPane');
            expect(action({ key: '2', code: 'Digit2' })).toBeNull();
            expect(action({ key: '5', code: 'Digit5', altKey: true })).toBeNull();
        });

        it('lists the pane keys only where they are on', () => {
            expect(formatShortcut('newFolder', 'other', true)).toBe('Alt+N, F7');
            expect(formatShortcut('newFolder', 'other', false)).toBe('Alt+N');
            expect(formatShortcut('delete', 'mac', true)).toBe('⌦, ⌘⌫, F8');
            expect(formatShortcut('copyToPane', 'other', true)).toBe('F5');
            expect(formatShortcut('copyToPane', 'other', false)).toBe('');
        });

        it('writes the pane numbers as a range', () => {
            expect(formatShortcut('focusPane', 'other', false)).toBe('Alt+1 … Alt+4');
            expect(formatShortcut('focusPane', 'mac', false)).toBe('⌥1 … ⌥4');
        });
    });

    describe('formatShortcut', () => {
        it('writes keys the way each platform shows them', () => {
            expect(formatShortcut('rename', 'other', false)).toBe('F2');
            expect(formatShortcut('rename', 'mac', false)).toBe('F2');
            expect(formatShortcut('copy', 'other', false)).toBe('Ctrl+C');
            expect(formatShortcut('copy', 'mac', false)).toBe('⌘C');
            expect(formatShortcut('newFolder', 'other', false)).toBe('Alt+N');
            expect(formatShortcut('newFolder', 'mac', false)).toBe('⌥N');
            expect(formatShortcut('properties', 'other', false)).toBe('Alt+Enter');
            expect(formatShortcut('properties', 'mac', false)).toBe('⌥↩');
            expect(formatShortcut('delete', 'other', false)).toBe('Delete');
            expect(formatShortcut('delete', 'mac', false)).toBe('⌦, ⌘⌫');
            expect(formatShortcut('search', 'other', false)).toBe('/');
            expect(formatShortcut('itemMenu', 'other', false)).toBe('Shift+F10, Menu');
            expect(formatShortcut('jump', 'other', false)).toBe('Type its first letters');
        });

        it('gives no two shortcuts the same key', () => {
            for (const platform of ['mac', 'other'] as KeyPlatform[]) {
                const chords = SHORTCUTS.flatMap(s => s.keys[platform].map(c => formatChord(c, platform)));
                expect(new Set(chords).size, platform).toBe(chords.length);
            }
        });
    });

    describe('detectPlatform', () => {
        it('tells a Mac from the rest', () => {
            expect(detectPlatform({ platform: 'MacIntel', userAgent: '' })).toBe('mac');
            expect(detectPlatform({ platform: '', userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0)' })).toBe('mac');
            expect(detectPlatform({ platform: 'Win32', userAgent: '' })).toBe('other');
            expect(detectPlatform({ platform: 'Linux x86_64', userAgent: '' })).toBe('other');
        });
    });
});
