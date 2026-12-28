import type { MockedObject } from 'vitest';
import { MessageService } from 'primeng/api';
import { AppMessagesService } from './app-messages.service';
import { HostGrantDeniedError } from './client-token';
import { spyObj } from '../../testing/spy-obj';

describe('AppMessagesService', () => {
    let messageService: MockedObject<MessageService>;
    let service: AppMessagesService;

    beforeEach(() => {
        messageService = spyObj<MessageService>('MessageService', ['add']);
        service = new AppMessagesService(messageService);
    });

    it('turns a missing host permission into what the user has to do about it', () => {
        service.showError(new HostGrantDeniedError('app.streamvessel.com'), 'Failed to load files');

        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
            summary: 'Allow access to app.streamvessel.com and try again.',
        }));
    });

    describe('defensive parsing', () => {
        it('uses error.error.message when present', () => {
            service.showError({ error: { message: 'a' } }, 'Header');
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', summary: 'Header: a' }));
        });

        it('falls back to error.message when error.error is absent', () => {
            service.showError({ message: 'b' }, 'Header');
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Header: b' }));
        });

        it('falls back to bare header when neither is present', () => {
            service.showError({}, 'Header');
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Header' }));
        });

        it('does not crash on a plain Error (e.g. HostNameError)', () => {
            const err: any = new Error('plain');
            err.name = 'HostNameError';
            expect(() => service.showError(err, 'Header')).not.toThrow();
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Header: plain' }));
        });

        it('does not crash on null / undefined', () => {
            expect(() => service.showError(null, 'Header')).not.toThrow();
            expect(() => service.showError(undefined, 'Header')).not.toThrow();
        });

        it('showErrorAndThrow uses the same defensive parse', () => {
            const err: any = new Error('plain');
            const obs$ = service.showErrorAndThrow(err, 'Header');
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Header: plain' }));
            obs$.subscribe({
                next: () => expect.fail('expected error'),
                error: (e) => expect(e).toBe(err),
            });
        });

        it('falls back to error.message when error.error is null', () => {
            service.showError({ error: null, message: 'outer' }, 'Header');
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Header: outer' }));
        });

        it('showError returns NEVER (never emits, never completes)', () => {
            let emittedOrCompleted = false;
            service.showError({}, 'H').subscribe({
                next: () => { emittedOrCompleted = true; },
                complete: () => { emittedOrCompleted = true; },
            });
            expect(emittedOrCompleted).toBe(false);
        });
    });

    describe('showWarn', () => {
        it('adds a warn message', () => {
            service.showWarn('Careful');
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn', summary: 'Careful', life: 4000 }));
        });
    });

    describe('showInfo', () => {
        it('adds an info message', () => {
            service.showInfo('Heads up');
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'info', summary: 'Heads up', life: 4000 }));
        });
    });
});
