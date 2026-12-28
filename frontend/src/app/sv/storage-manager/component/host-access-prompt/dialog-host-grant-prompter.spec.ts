import type { MockedObject } from 'vitest';
import { NgZone } from '@angular/core';
import { of } from 'rxjs';
import { DialogService } from 'primeng/dynamicdialog';
import { DialogHostGrantPrompter } from './dialog-host-grant-prompter';
import { HostAccessPromptComponent } from './host-access-prompt.component';
import { spyObj } from '../../../../../testing/spy-obj';

describe('DialogHostGrantPrompter', () => {
    let dialog: MockedObject<DialogService>;
    let zone: NgZone;
    let prompter: DialogHostGrantPrompter;

    beforeEach(() => {
        dialog = spyObj<DialogService>('DialogService', ['open']);
        zone = new NgZone({ enableLongStackTrace: false });
        prompter = new DialogHostGrantPrompter(dialog, zone);
    });

    // A relay reads its source outside the Angular zone (see outsideZone) and asks for the
    // source host from there; a dialog opened outside the zone is not drawn.
    it('opens the dialog inside the Angular zone when asked from outside it', () => {
        let openedInZone: boolean | null = null;
        dialog.open.mockImplementation(() => {
            openedInZone = NgZone.isInAngularZone();
            return { onClose: of(true) } as any;
        });

        zone.runOutsideAngular(() => void prompter.prompt('h', []));

        expect(openedInZone).toBe(true);
    });

    it('opens the priming dialog with the host and origins and resolves its grant', async () => {
        dialog.open.mockReturnValue({ onClose: of(true) } as any);

        await expect(prompter.prompt('s3.wasabisys.com', ['https://s3.wasabisys.com/*'])).resolves.toEqual(true);

        expect(dialog.open).toHaveBeenCalledWith(HostAccessPromptComponent, expect.objectContaining({
            data: expect.objectContaining({ host: 's3.wasabisys.com', origins: ['https://s3.wasabisys.com/*'] }),
        }));
    });

    // The dialog resolves undefined when dismissed rather than answered, so the
    // coercion to boolean is load-bearing, not decoration.
    it('resolves false when the dialog closes without a grant', async () => {
        dialog.open.mockReturnValue({ onClose: of(undefined) } as any);

        await expect(prompter.prompt('h', [])).resolves.toEqual(false);
    });

    it('passes the reason through to the dialog', () => {
        dialog.open.mockReturnValue({ onClose: of(true) } as any);

        void prompter.prompt('app.streamvessel.com', ['https://app.streamvessel.com/*'], 'because');
        expect(dialog.open).toHaveBeenCalledWith(HostAccessPromptComponent, expect.objectContaining({
            data: expect.objectContaining({ reason: 'because' }),
        }));
    });
});
