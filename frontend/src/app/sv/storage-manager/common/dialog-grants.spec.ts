import type { Mock } from 'vitest';
import { DialogGrants } from './dialog-grants';

describe('DialogGrants', () => {
    let release: Mock;
    let grants: DialogGrants;

    beforeEach(() => {
        release = vi.fn();
        grants = new DialogGrants(release);
    });

    it('gives back what it was granted when the dialog closes unsaved', () => {
        grants.add(['https://a.example.com/*']);

        grants.closed(false);

        expect(release).toHaveBeenCalledTimes(1);

        expect(release).toHaveBeenCalledWith(['https://a.example.com/*']);
    });

    it('gives nothing back when the dialog saved', () => {
        grants.add(['https://a.example.com/*']);

        grants.closed(true);

        expect(release).not.toHaveBeenCalled();
    });

    // A Test still waiting on its permission prompt when the user closed the dialog.
    it('gives back a grant that lands after an unsaved close', () => {
        grants.closed(false);
        expect(release).not.toHaveBeenCalled();

        grants.add(['https://late.example.com/*']);

        expect(release).toHaveBeenCalledTimes(1);

        expect(release).toHaveBeenCalledWith(['https://late.example.com/*']);
    });

    // Cancel, the X and Escape stay live while a save is writing.
    it('keeps what was granted once a save has started, whatever the close says', () => {
        grants.add(['https://a.example.com/*']);
        grants.keep();

        grants.closed(false);
        grants.add(['https://late.example.com/*']);

        expect(release).not.toHaveBeenCalled();
    });

    it('asks for nothing when nothing was granted', () => {
        grants.closed(false);

        expect(release).not.toHaveBeenCalled();
    });
});
