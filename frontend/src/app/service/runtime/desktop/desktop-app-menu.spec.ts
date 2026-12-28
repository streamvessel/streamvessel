import type { Mock } from 'vitest';
import { NgZone } from '@angular/core';
import { DesktopAppMenu } from './desktop-app-menu';
import { fromInsideZone, fromOutsideZone } from '../testing/outside-zone';

describe('DesktopAppMenu', () => {
    const menu = () => new DesktopAppMenu(new NgZone({}));
    let api: {
        set: Mock;
        onCommand: Mock;
        native: Mock;
        state: Mock;
    };
    let listener: (id: string) => void;
    let off: Mock;

    beforeEach(() => {
        off = vi.fn();
        api = {
            set: vi.fn(),
            onCommand: vi.fn().mockImplementation((cb: (id: string) => void) => { listener = cb; return off; }),
            native: vi.fn(),
            state: vi.fn(),
        };
        (window as any).electronAPI = { menu: api };
    });

    afterEach(() => delete (window as any).electronAPI);

    it('sends the entries to the main process', () => {
        menu().set([{ menu: 'help', id: 'help', label: 'Show the keys' }]);
        expect(api.set).toHaveBeenCalledTimes(1);
        expect(api.set).toHaveBeenCalledWith([{ menu: 'help', id: 'help', label: 'Show the keys' }]);
    });

    it('sends which entries can run', () => {
        menu().state({ rename: false, copy: true });
        expect(api.state).toHaveBeenCalledWith({ rename: false, copy: true });
    });

    it('emits the ids the user picks, and stops listening when unsubscribed', () => {
        const ids: string[] = [];
        const sub = menu().commands().subscribe(id => ids.push(id));
        listener('rename');
        sub.unsubscribe();
        expect(ids).toEqual(['rename']);
        expect(off).toHaveBeenCalled();
    });

    it('emits a command inside the Angular zone', () => {
        let inZone: boolean;
        fromInsideZone(() => menu().commands().subscribe(() => inZone = NgZone.isInAngularZone()));
        fromOutsideZone(() => listener('rename'));
        expect(inZone).toBe(true);
    });

    it('asks for a native edit action', () => {
        menu().native('paste');
        expect(api.native).toHaveBeenCalledTimes(1);
        expect(api.native).toHaveBeenCalledWith('paste');
    });
});
