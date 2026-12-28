import type { MockedObject } from 'vitest';
import { NgZone } from '@angular/core';
import { redrawAfterOverlayListeners } from './overlay-redraw';
import { spyObj } from '../../testing/spy-obj';

describe('redrawAfterOverlayListeners', () => {
    let zone: MockedObject<NgZone>;
    let remove: () => void;
    let dialog: HTMLElement;
    let mask: HTMLElement;

    beforeEach(() => {
        zone = spyObj<NgZone>('NgZone', ['run', 'runOutsideAngular']);
        zone.runOutsideAngular.mockImplementation(<T>(fn: () => T) => fn());
        remove = redrawAfterOverlayListeners(zone, window);
        mask = document.createElement('div');
        mask.className = 'p-dialog-mask p-overlay-mask';
        dialog = document.createElement('div');
        dialog.className = 'p-dialog';
        mask.appendChild(dialog);
    });

    afterEach(() => {
        remove();
        mask.remove();
    });

    const escape = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    it('redraws on Escape while a dialog is open', () => {
        document.body.appendChild(mask);

        escape();

        expect(zone.run).toHaveBeenCalledTimes(1);
    });

    it('leaves Escape alone with no dialog open, and every other key', () => {
        escape();
        document.body.appendChild(mask);
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));

        expect(zone.run).not.toHaveBeenCalled();
    });

    it('redraws on a press on the mask, and not on one inside the dialog', () => {
        document.body.appendChild(mask);

        dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        expect(zone.run).not.toHaveBeenCalled();

        mask.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        expect(zone.run).toHaveBeenCalledTimes(1);
    });

    it('listens outside the zone, and stops once removed', () => {
        document.body.appendChild(mask);
        expect(zone.runOutsideAngular).toHaveBeenCalled();

        remove();
        escape();

        expect(zone.run).not.toHaveBeenCalled();
    });

    it('redraws on a click while a popup is open, and not with none open', () => {
        document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(zone.run).not.toHaveBeenCalled();

        const popover = document.createElement('div');
        popover.className = 'p-popover';
        document.body.appendChild(popover);
        try {
            document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            expect(zone.run).toHaveBeenCalledTimes(1);
        }
        finally {
            popover.remove();
        }
    });

    it('redraws when an overlay ends its animation, and not when anything else does', () => {
        document.body.appendChild(mask);
        const row = document.createElement('div');
        document.body.appendChild(row);
        try {
            row.dispatchEvent(new Event('transitionend', { bubbles: true }));
            expect(zone.run).not.toHaveBeenCalled();

            mask.dispatchEvent(new Event('animationend', { bubbles: true }));
            dialog.dispatchEvent(new Event('transitionend', { bubbles: true }));
            expect(zone.run).toHaveBeenCalledTimes(2);
        }
        finally {
            row.remove();
        }
    });
});
