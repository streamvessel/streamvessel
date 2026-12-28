import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { MessageService } from 'primeng/api';
import { ClipboardService } from './clipboard.service';
import { spyObj } from '../../testing/spy-obj';

describe('ClipboardService', () => {

    let service: ClipboardService;
    let messages: MockedObject<MessageService>;

    beforeEach(() => {
        messages = spyObj<MessageService>('MessageService', ['add']);
        TestBed.configureTestingModule({
            providers: [ClipboardService, { provide: MessageService, useValue: messages }]
        });
        service = TestBed.inject(ClipboardService);
    });

    it('writes the value and toasts the default summary', async () => {
        const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();

        await service.copy('svmcp_secret');

        expect(write).toHaveBeenCalledWith('svmcp_secret');
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'success', summary: 'Copied'
        }));
    });

    it('toasts the caller-supplied summary', async () => {
        vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();

        await service.copy('svmcp_secret', 'Token copied');

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'success', summary: 'Token copied'
        }));
    });

    // A rejected writeText must not surface as an unhandled rejection: the value is
    // on screen and the user can still select it by hand.
    it('toasts a recovery hint when the browser blocks the clipboard', async () => {
        vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));

        await service.copy('svmcp_secret');

        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'error',
            summary: 'Could not copy',
            detail: 'Your browser blocked the clipboard. Try copying manually.'
        }));
    });
});
