import type { Mock } from 'vitest';
import { fakeAsync, tick } from '@angular/core/testing';
import { NgZone } from '@angular/core';
import { DELETE_DELAY_MS, UNDO_LIFE_MS, UndoService } from './undo.service';

describe('UndoService', () => {
    let service: UndoService;
    let undone: Mock;
    let committed: Mock;

    beforeEach(() => {
        service = new UndoService(new NgZone({ enableLongStackTrace: false }));
        undone = vi.fn();
        committed = vi.fn();
    });

    afterEach(() => service.ngOnDestroy());

    it('sends what it holds back once the time runs out', fakeAsync(() => {
        service.offer({ message: 'Deleted a.txt', undo: undone, commit: committed, lifeMs: DELETE_DELAY_MS });

        tick(DELETE_DELAY_MS - 1);
        expect(committed).not.toHaveBeenCalled();
        tick(1);

        expect(committed).toHaveBeenCalledTimes(1);
        expect(undone).not.toHaveBeenCalled();
        expect(service.current).toBeNull();
    }));

    it('undoes instead, and then never sends it', fakeAsync(() => {
        service.offer({ message: 'Deleted a.txt', undo: undone, commit: committed });

        service.undo();
        tick(UNDO_LIFE_MS);

        expect(undone).toHaveBeenCalledTimes(1);
        expect(committed).not.toHaveBeenCalled();
    }));

    // A second delete must not drop the first: the first is sent as the bar moves on.
    it('settles the offer before when a new one arrives', fakeAsync(() => {
        service.offer({ message: 'first', undo: undone, commit: committed });
        service.offer({ message: 'second', undo: () => { }, commit: () => { } });

        expect(committed).toHaveBeenCalledTimes(1);
        expect(service.current.message).toBe('second');
        tick(UNDO_LIFE_MS);
    }));

    it('sends nothing from a page that is going away', () => {
        service.offer({ message: 'Deleted a.txt', undo: undone, commit: committed });

        window.dispatchEvent(new Event('pagehide'));

        expect(committed).not.toHaveBeenCalled();
        expect(undone).toHaveBeenCalledTimes(1);
        expect(service.current).toBeNull();
    });

    it('leaves a move alone when the page goes: it already happened', () => {
        service.offer({ message: 'Moved a.txt to b', undo: undone });

        window.dispatchEvent(new Event('pagehide'));

        expect(undone).not.toHaveBeenCalled();
    });

    // A file written where one waits to be deleted must not be deleted after it lands.
    it('sends a held-back delete before a write, and says when it has gone', async () => {
        let sent: () => void;
        committed.mockReturnValue(new Promise<void>(resolve => sent = resolve));
        service.offer({ message: 'Deleted a.txt', undo: undone, commit: committed });

        const flushed = service.flush();
        let done = false;
        void flushed.then(() => done = true);
        await Promise.resolve();

        expect(committed).toHaveBeenCalledTimes(1);
        expect(done).toBe(false);
        sent();
        await flushed;
        expect(done).toBe(true);
        expect(service.current).toBeNull();
    });

    // The timer sent it a moment ago and it is still on the wire: a write now must still wait.
    it('waits on a delete already sent and not yet finished', async () => {
        let sent: () => void;
        committed.mockReturnValue(new Promise<void>(resolve => sent = resolve));
        service.offer({ message: 'Deleted a.txt', undo: undone, commit: committed });
        service.settle();

        const flushed = service.flush();
        let done = false;
        void flushed.then(() => done = true);
        await Promise.resolve();

        expect(committed).toHaveBeenCalledTimes(1);
        expect(done).toBe(false);
        sent();
        await flushed;
        expect(done).toBe(true);
        await Promise.resolve();
        expect(service.flush()).toBeNull();
    });

    it('has nothing to wait for when no delete is held back', () => {
        service.offer({ message: 'Moved a.txt to b', undo: undone });

        expect(service.flush()).toBeNull();
        expect(service.current).toBeNull();
    });

    // A move finishing in the background must not cut a delete's window short.
    it('keeps a held-back delete on offer when a move finishes', fakeAsync(() => {
        service.offer({ message: 'Deleted a.txt', undo: undone, commit: committed });
        service.offer({ message: 'Moved b to c', undo: () => { } });

        expect(committed).not.toHaveBeenCalled();
        expect(service.current.message).toBe('Deleted a.txt');
        tick(DELETE_DELAY_MS);
    }));

    it('still takes the next offer when sending the last one throws', () => {
        committed.mockImplementation(() => {
            throw new Error('connection removed');
        });
        service.offer({ message: 'first', undo: undone, commit: committed });

        service.offer({ message: 'second', undo: () => { }, commit: () => { } });

        expect(service.current.message).toBe('second');
    });
});
