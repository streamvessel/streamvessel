import type { Mock, MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { NEW_CONNECTION_FROM_MENU, NewConnectionRequests } from '../../service/new-connection-requests.service';
import { Subject } from 'rxjs';
import { MessageService } from 'primeng/api';
import { AppMenu } from '../../../../service/runtime/app-menu';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { DialogModule } from 'primeng/dialog';
import { AppMenuService, CLOSE_OVERLAY_FIRST, MENU_STATE_AUDIT_MS, OPEN_CONNECTION_FIRST } from './app-menu.service';
import { NOT_AVAILABLE_NOW, SELECT_FIRST } from './explorer-commands.service';
import { ShortcutListComponent } from './shortcut-list.component';
import { ShortcutListService } from './shortcut-list.service';
import { ExplorerCommandsService } from './explorer-commands.service';
import { KEY_PLATFORM } from './key-platform';
import { PANE_KEYS } from './pane-keys';
import { commandShortcut } from './shortcuts';
import { spyObj } from '../../../../../testing/spy-obj';

function fakeMenu(available: boolean): MockedObject<AppMenu> & {
    available: boolean;
} {
    return Object.assign(spyObj<AppMenu>('AppMenu', ['set', 'commands', 'native', 'state']), { available });
}

function configure(menu: AppMenu, messages: MessageService): void {
    TestBed.configureTestingModule({
        declarations: [ShortcutListComponent],
        imports: [DialogModule, NoopAnimationsModule],
        providers: [
            { provide: AppMenu, useValue: menu },
            { provide: MessageService, useValue: messages },
            { provide: KEY_PLATFORM, useValue: 'other' },
            { provide: PANE_KEYS, useValue: true },
        ],
    });
}

describe('AppMenuService', () => {
    let picks: Subject<string>;
    let menu: MockedObject<AppMenu> & {
        available: boolean;
    };
    let commands: ExplorerCommandsService;
    let messages: MockedObject<MessageService>;
    let runner: Mock;
    let input: HTMLElement | undefined;

    beforeEach(() => {
        vi.useFakeTimers();
        picks = new Subject<string>();
        menu = fakeMenu(true);
        menu.commands.mockReturnValue(picks);
        messages = spyObj<MessageService>('MessageService', ['add']);
        configure(menu, messages);
        commands = TestBed.inject(ExplorerCommandsService);
        runner = vi.fn();
        TestBed.inject(AppMenuService).start();
    });

    afterEach(() => {
        input?.remove();
        input = undefined;
        vi.useRealTimers();
    });

    /** Draws the page, then lets the audit window pass. */
    function settle(): void {
        TestBed.tick();
        vi.advanceTimersByTime(MENU_STATE_AUDIT_MS);
    }

    const lastState = () => vi.mocked(menu.state).mock.calls.at(-1)![0];

    function focusInput(): void {
        input = document.createElement('input');
        document.body.appendChild(input);
        input.focus();
    }

    function focusButton(inShell: boolean): void {
        input = document.createElement('div');
        input.className = inShell ? 'explorer-shell' : '';
        const button = document.createElement('button');
        input.appendChild(button);
        document.body.appendChild(input);
        button.focus();
    }

    it('sends the entries once', () => {
        TestBed.inject(AppMenuService).start();
        expect(menu.set).toHaveBeenCalledTimes(1);
        expect(vi.mocked(menu.set).mock.calls[0][0].length).toBeGreaterThan(10);
    });

    it('greys out the explorer commands until an explorer is on screen, and never the clipboard ones', () => {
        settle();
        expect(menu.state).toHaveBeenCalledTimes(1);
        const state = lastState();
        expect(state['rename']).toBe(false);
        expect(state['delete']).toBe(false);
        expect(state['focusPane:2']).toBe(false);
        expect(state['help']).toBe(true);
        for (const id of ['cut', 'copy', 'paste', 'selectAll']) {
            expect(state[id]).toBe(true);
        }
    });

    it('enables what the explorer says can run', () => {
        commands.attach(runner, shortcut => shortcut.action === 'delete' ? SELECT_FIRST : null);
        settle();
        expect(lastState()['rename']).toBe(true);
        expect(lastState()['delete']).toBe(false);
    });

    it('greys out every explorer command while a dialog is open', () => {
        commands.attach(runner);
        input = document.createElement('div');
        input.className = 'p-dialog-mask p-overlay-mask';
        document.body.appendChild(input);
        settle();
        expect(lastState()['rename']).toBe(false);
        expect(lastState()['help']).toBe(false);
        expect(lastState()['copy']).toBe(true);
    });

    it('greys every explorer command while a dialog without a mask is open, such as the upload dialog', () => {
        commands.attach(runner);
        input = document.createElement('div');
        input.className = 'p-dialog';
        document.body.appendChild(input);
        settle();
        expect(lastState()['upload']).toBe(false);
        expect(lastState()['refresh']).toBe(false);
        picks.next('upload');
        expect(runner).not.toHaveBeenCalled();
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: CLOSE_OVERLAY_FIRST }));
    });

    it('sends one message for a burst of renders, and none when nothing changed', () => {
        settle();
        commands.attach(runner);
        for (let i = 0; i < 50; i++) {
            TestBed.tick();
        }
        vi.advanceTimersByTime(MENU_STATE_AUDIT_MS);
        expect(menu.state).toHaveBeenCalledTimes(2);
        settle();
        settle();
        expect(menu.state).toHaveBeenCalledTimes(2);
    });

    it('says why a picked command cannot run, rather than running it', () => {
        commands.attach(runner, () => SELECT_FIRST);
        picks.next('rename');
        expect(runner).not.toHaveBeenCalled();
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: SELECT_FIRST }));
    });

    it('gives a reason where the explorer refuses without one', () => {
        commands.attach(runner, () => '');
        picks.next('rename');
        expect(runner).not.toHaveBeenCalled();
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: NOT_AVAILABLE_NOW }));
    });

    it('opens New connection on the connections page when it is on screen', () => {
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        const asked = vi.fn();
        const sub = TestBed.inject(NewConnectionRequests).asked$.subscribe(asked);
        commands.attach(runner, () => 'never asked');
        picks.next('newConnection');
        sub.unsubscribe();
        expect(asked).toHaveBeenCalledTimes(1);
        expect(navigate).not.toHaveBeenCalled();
        expect(runner).not.toHaveBeenCalled();
    });

    it('goes to the connections page to open New connection from anywhere else', () => {
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        picks.next('newConnection');
        expect(navigate).toHaveBeenCalledWith(['/s3-connections'],
            { queryParams: { openDialog: 'true', source: NEW_CONNECTION_FROM_MENU } });
        expect(messages.add).not.toHaveBeenCalled();
    });

    it('never greys out New connection or Keyboard shortcuts, explorer or not', () => {
        settle();
        expect(lastState()['newConnection']).toBe(true);
        commands.attach(runner, () => SELECT_FIRST);
        settle();
        expect(lastState()['newConnection']).toBe(true);
        expect(lastState()['help']).toBe(true);
        expect(lastState()['upload']).toBe(false);
    });

    it('runs a picked command in the explorer, with the pane number', () => {
        commands.attach(runner);
        picks.next('focusPane:2');
        expect(runner).toHaveBeenCalledTimes(1);
        expect(runner).toHaveBeenCalledWith(commandShortcut('focusPane'), 2);
    });

    it('runs a picked command without a pane number', () => {
        commands.attach(runner);
        picks.next('rename');
        expect(runner).toHaveBeenCalledTimes(1);
        expect(runner).toHaveBeenCalledWith(commandShortcut('rename'), undefined);
    });

    it('ignores an id it does not know', () => {
        commands.attach(runner);
        picks.next('reload');
        expect(runner).not.toHaveBeenCalled();
        expect(menu.native).not.toHaveBeenCalled();
    });

    it('pastes as text into a focused text field', () => {
        commands.attach(runner);
        focusInput();
        picks.next('paste');
        expect(menu.native).toHaveBeenCalledTimes(1);
        expect(menu.native).toHaveBeenCalledWith('paste');
        expect(runner).not.toHaveBeenCalled();
    });

    it('runs an explorer command picked while a text field has focus', () => {
        commands.attach(runner);
        focusInput();
        picks.next('rename');
        expect(runner).toHaveBeenCalledWith(commandShortcut('rename'), undefined);
        expect(menu.native).not.toHaveBeenCalled();
    });

    it('says to close a dialog that is in the way, rather than doing nothing', () => {
        commands.attach(runner);
        input = document.createElement('div');
        input.className = 'p-dialog-mask p-overlay-mask';
        document.body.appendChild(input);
        picks.next('rename');
        expect(runner).not.toHaveBeenCalled();
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: CLOSE_OVERLAY_FIRST }));
    });

    it('shows the keyboard shortcuts where no explorer is on screen', () => {
        picks.next('help');
        expect(TestBed.inject(ShortcutListService).visible()).toBe(true);
        expect(document.querySelector('app-shortcut-list')).not.toBeNull();
        expect(messages.add).not.toHaveBeenCalled();

        TestBed.inject(ShortcutListService).visible.set(false);
        TestBed.tick();
        expect(document.querySelector('app-shortcut-list')).toBeNull();
    });

    it('leaves the keyboard shortcuts to the explorer when one is on screen', () => {
        commands.attach(runner);
        picks.next('help');
        expect(runner).toHaveBeenCalledWith(commandShortcut('help'), undefined);
        expect(document.querySelector('app-shortcut-list')).toBeNull();
    });

    it('runs a clipboard command in the explorer when focus is inside it', () => {
        commands.attach(runner);
        focusButton(true);
        picks.next('selectAll');
        expect(runner).toHaveBeenCalledTimes(1);
        expect(runner).toHaveBeenCalledWith(commandShortcut('selectAll'), undefined);
        expect(menu.native).not.toHaveBeenCalled();
    });

    it('runs a clipboard command natively when focus is outside the explorer', () => {
        commands.attach(runner);
        focusButton(false);
        picks.next('selectAll');
        expect(menu.native).toHaveBeenCalledTimes(1);
        expect(menu.native).toHaveBeenCalledWith('selectAll');
        expect(runner).not.toHaveBeenCalled();
    });

    it('runs other commands in the explorer when focus is outside it', () => {
        commands.attach(runner);
        focusButton(false);
        picks.next('rename');
        expect(runner).toHaveBeenCalledTimes(1);
        expect(runner).toHaveBeenCalledWith(commandShortcut('rename'), undefined);
    });

    it('says to open a connection when no explorer is on screen', () => {
        picks.next('rename');
        expect(messages.add).toHaveBeenCalledTimes(1);
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ summary: OPEN_CONNECTION_FIRST }));
    });

    it('still copies natively when no explorer is on screen', () => {
        picks.next('copy');
        expect(menu.native).toHaveBeenCalledTimes(1);
        expect(menu.native).toHaveBeenCalledWith('copy');
        expect(messages.add).not.toHaveBeenCalled();
    });
});

describe('AppMenuService where the host has no menu', () => {
    it('sends no entries and listens for nothing', () => {
        const menu = fakeMenu(false);
        configure(menu, spyObj<MessageService>('MessageService', ['add']));

        TestBed.inject(AppMenuService).start();

        expect(menu.set).not.toHaveBeenCalled();
        expect(menu.commands).not.toHaveBeenCalled();
    });
});
