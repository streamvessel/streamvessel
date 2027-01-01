import { Location } from '@angular/common';
import { SpyLocation } from '@angular/common/testing';
import { TestBed } from '@angular/core/testing';
import { AssistantSheet, SHEET_GENERATION, SHEET_MARKER } from './assistant-sheet.service';

describe('AssistantSheet', () => {
    let location: SpyLocation;
    let sheet: AssistantSheet;

    function make(narrow = true): void {
        sheet = TestBed.inject(AssistantSheet);
        sheet.setNarrow(narrow);
        sheet.attach();
    }

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [AssistantSheet, { provide: Location, useClass: SpyLocation }],
        });
        location = TestBed.inject(Location) as SpyLocation;
        location.go('/s3-explorer', '', { navigationId: 1, storage: 'token' });
    });

    const marker = () => (location.getState() as Record<string, unknown>)?.[SHEET_MARKER];
    /** SpyLocation's own record of the history: how many entries, and which one the page stands on. */
    const spy = () => location as unknown as { _history: unknown[]; _historyIndex: number };
    const entries = () => spy()._history.length;
    const at = () => spy()._historyIndex;

    it('pushes nothing on a wide window, and Back from elsewhere leaves the dock open', () => {
        make(false);
        sheet.open();
        expect(sheet.mode()).toBe('open');
        expect(entries()).toBe(2);
        location.go('/s3-explorer?path=a%2F', '', { navigationId: 2 });
        location.back();
        expect(sheet.mode()).toBe('open');
    });

    it('opens over one entry of its own on a phone, keeping the URL and the state under it, and Back closes it', () => {
        make();
        sheet.open();
        expect(entries()).toBe(3);
        expect(location.path()).toBe('/s3-explorer');
        expect(location.getState()).toMatchObject({ storage: 'token', [SHEET_MARKER]: 'chat' });

        location.back();
        expect(sheet.mode()).toBe('closed');
        expect(sheet.opened()).toBe(true);
    });

    it('closes by going back off its own entry, so the history does not grow', () => {
        make();
        sheet.open();
        sheet.close();
        expect(sheet.mode()).toBe('closed');
        expect(at()).toBe(1);
        sheet.open();
        expect(at()).toBe(2);
    });

    it('peeks at a place and comes back to the chat by Back, the return bar or opening it', () => {
        make();
        sheet.open();
        sheet.peek();
        expect(sheet.mode()).toBe('peek');
        expect(marker()).toBe('peek');
        location.back();
        expect(sheet.mode()).toBe('open');

        location.forward();
        expect(sheet.mode()).toBe('peek');
        sheet.returnToChat();
        expect(sheet.mode()).toBe('open');
        expect(marker()).toBe('chat');
        expect(at()).toBe(2);
    });

    it('leaves the explorer\'s own folder steps to it while peeking, and pushes a fresh entry to come back over them', () => {
        make();
        sheet.open();
        sheet.peek();
        location.go('/s3-explorer?path=old%2F', '', { navigationId: 3 });
        location.go('/s3-explorer?path=old%2Fdeep%2F', '', { navigationId: 4 });
        location.back();
        expect(sheet.mode()).toBe('peek');

        sheet.returnToChat();
        expect(sheet.mode()).toBe('open');
        expect(location.path()).toBe('/s3-explorer?path=old%2F');
        expect(marker()).toBe('chat');
        location.back();
        expect(sheet.mode()).toBe('closed');
    });

    // After a close, the entries of the earlier opening are left in the history: Back over them opens nothing.
    it('reads the entries of an opening the user closed as unmarked', () => {
        make();
        sheet.open();
        sheet.peek();
        location.go('/s3-explorer?path=old%2F', '', { navigationId: 3 });
        sheet.returnToChat();
        sheet.close();
        expect(sheet.mode()).toBe('closed');

        location.back();
        location.back();
        expect(sheet.mode()).toBe('closed');
        location.back();
        expect(sheet.mode()).toBe('closed');
    });

    it('takes a phone width with the dock open as an opening, once, and ends a peek when the window widens', () => {
        make(false);
        sheet.open();
        sheet.setNarrow(true);
        expect(marker()).toBe('chat');
        sheet.setNarrow(false);
        sheet.setNarrow(true);
        expect(entries()).toBe(3);

        sheet.peek();
        sheet.setNarrow(false);
        expect(sheet.mode()).toBe('open');
    });

    // Beside the panes the explorer's folder steps push entries over the chat's, and Back is theirs.
    it('leaves the dock open on Back at a desktop width, after the window widens from a phone', () => {
        make();
        sheet.open();
        sheet.setNarrow(false);
        location.go('/s3-explorer?path=a%2F', '', { navigationId: 2 });
        location.go('/s3-explorer?path=b%2F', '', { navigationId: 3 });
        location.back();
        expect(sheet.mode()).toBe('open');
        location.back();
        location.back();
        expect(sheet.mode()).toBe('open');
    });

    it('comes back from a peek onto the chat entry though a replace dropped its marker', () => {
        make();
        sheet.open();
        location.replaceState('/s3-explorer', '', { navigationId: 2, storage: 'token' });
        sheet.peek();
        sheet.returnToChat();
        expect(sheet.mode()).toBe('open');
        expect(at()).toBe(2);
        expect(marker()).toBe('chat');
        location.back();
        expect(sheet.mode()).toBe('closed');
    });

    // A reload starts a new generation: entries of the load before read as unmarked, unless it lands on one.
    it('takes up no entry of an earlier page load but the one it reloads on', () => {
        make();
        sheet.open();
        sheet.close();
        location.forward();
        const reloaded = new AssistantSheet(location);
        reloaded.setNarrow(true);
        location.back();
        reloaded.attach();
        location.forward();
        expect(reloaded.mode()).toBe('closed');
        sheet.ngOnDestroy();
    });

    it('opens on a reload onto one of its entries', () => {
        location.go('/s3-explorer', '', { navigationId: 5, [SHEET_MARKER]: 'chat', [SHEET_GENERATION]: 3 });
        make();
        expect(sheet.mode()).toBe('open');
        expect(sheet.opened()).toBe(true);
        location.back();
        expect(sheet.mode()).toBe('closed');
    });

    it('stops following Back when the explorer goes', () => {
        make();
        sheet.open();
        sheet.ngOnDestroy();
        location.back();
        expect(sheet.mode()).toBe('open');
    });
});
