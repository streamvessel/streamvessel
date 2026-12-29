import { menuAccelerator, menuEntries } from './app-menu-entries';
import { CommandAction, SHORTCUTS } from './shortcuts';

const ids = (entries: ReturnType<typeof menuEntries>) => entries.filter((e): e is Extract<typeof e, {
    id: string;
}> => 'id' in e).map(e => e.id);

describe('menuEntries', () => {

    it('puts every command in the menu', () => {
        const commands = SHORTCUTS.filter(s => s.kind === 'command').map(s => s.action as CommandAction);
        const listed = new Set(ids(menuEntries('other', true)).map(id => id.split(':')[0]));
        expect(commands.filter(action => !listed.has(action))).toEqual([]);
    });

    it('lays the commands out in File, Edit, View and Help', () => {
        const entries = menuEntries('other', true);
        const inMenu = (menu: string) => ids(entries.filter(e => e.menu === menu));
        expect(inMenu('file')).toEqual(['newConnection', 'upload', 'download', 'newFolder', 'rename', 'delete', 'deleteForGood', 'properties']);
        expect(inMenu('edit')).toEqual(['cut', 'copy', 'paste', 'selectAll', 'copyToPane', 'moveToPane']);
        expect(inMenu('view')).toEqual(['refresh', 'search', 'focusPane:1', 'focusPane:2', 'focusPane:3', 'focusPane:4']);
        expect(inMenu('help')).toEqual(['help']);
    });

    it('labels entries as the shortcut list does, and each pane by its number', () => {
        const entries = menuEntries('other', true) as any[];
        expect(entries.find(e => e.id === 'rename').label).toBe('Rename');
        expect(entries.find(e => e.id === 'focusPane:3').label).toBe('Go to pane 3');
    });

    it('names Select all and Keyboard shortcuts as the shortcut list does', () => {
        const entries = menuEntries('other', true) as any[];
        expect(entries.find(e => e.id === 'selectAll').label).toBe('Select all');
        expect(entries.find(e => e.id === 'help').label).toBe('Keyboard shortcuts');
    });

    it('shows the first key of each command on Windows', () => {
        const entries = menuEntries('other', true) as any[];
        const key = (id: string) => entries.find(e => e.id === id).accelerator;
        expect(key('rename')).toBe('F2');
        expect(key('copy')).toBe('Ctrl+C');
        expect(key('newFolder')).toBe('Alt+N');
        expect(key('properties')).toBe('Alt+Enter');
        expect(key('focusPane:2')).toBe('Alt+2');
        expect(key('search')).toBe('/');
        expect(key('help')).toBe('?');
        expect(key('copyToPane')).toBe('F5');
        expect(key('refresh')).toBe('Ctrl+R');
        expect(key('upload')).toBeUndefined();
        expect(key('newConnection')).toBeUndefined();
    });

    it('gives a Mac keys only for the clipboard commands, so other keys still reach text fields', () => {
        const entries = menuEntries('mac', true) as any[];
        const key = (id: string) => entries.find(e => e.id === id).accelerator;
        expect(key('copy')).toBe('Cmd+C');
        expect(key('cut')).toBe('Cmd+X');
        expect(key('paste')).toBe('Cmd+V');
        expect(key('selectAll')).toBe('Cmd+A');
        expect(key('delete')).toBeUndefined();
        expect(key('rename')).toBeUndefined();
        expect(key('search')).toBeUndefined();
        expect(key('focusPane:1')).toBeUndefined();
        expect(key('refresh')).toBeUndefined();
    });

    it('has no pane-key accelerator for Copy to another pane when the pane keys are off', () => {
        const entries = menuEntries('other', false) as any[];
        expect(entries.find(e => e.id === 'copyToPane').accelerator).toBeUndefined();
    });
});

describe('menuAccelerator', () => {
    it('writes chords in Electron accelerator syntax', () => {
        expect(menuAccelerator({ key: 'a', mod: true }, 'other')).toBe('Ctrl+A');
        expect(menuAccelerator({ key: 'Backspace', mod: true }, 'mac')).toBe('Cmd+Backspace');
        expect(menuAccelerator({ code: 'KeyN', alt: true }, 'other')).toBe('Alt+N');
        expect(menuAccelerator({ key: 'ArrowUp', shift: true }, 'other')).toBe('Shift+Up');
    });
});
