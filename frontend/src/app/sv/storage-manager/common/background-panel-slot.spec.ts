import { ElementRef } from '@angular/core';
import { nameBackgroundPanel } from './background-panel-slot';

describe('nameBackgroundPanel', () => {
    // The panels open with an empty header, and PrimeNG calls every dynamic dialog modal.
    it('names the dialog around the panel and says it is not modal', () => {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        const host = document.createElement('app-panel');
        dialog.appendChild(host);

        nameBackgroundPanel(new ElementRef(host), 'Transfer progress');

        expect(dialog.getAttribute('aria-label')).toBe('Transfer progress');
        expect(dialog.getAttribute('aria-modal')).toBe('false');
    });

    it('does nothing outside a dialog', () => {
        expect(() => nameBackgroundPanel(new ElementRef(document.createElement('div')), 'x')).not.toThrow();
    });
});
