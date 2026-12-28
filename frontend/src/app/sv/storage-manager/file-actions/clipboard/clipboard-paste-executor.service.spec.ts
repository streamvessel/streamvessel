import type { MockedObject } from 'vitest';
import { ClipboardPasteExecutorService } from './clipboard-paste-executor.service';
import { UndoService } from '../undo/undo.service';
import { WritePreflightService } from '../write-preflight/write-preflight.service';
import { ConflictPromptService } from '../write-preflight/conflict-prompt.service';
import { ExplorerClipboardService } from './explorer-clipboard.service';
import { FileCopyMoveService } from '../file-copy-move/file-copy-move.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { S3LocalConnectionService } from '../../connectors/s3/extension/s3-local-connection.service';
import { HostAccessService } from '../../service/host-access.service';
import { of, Subject } from 'rxjs';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('ClipboardPasteExecutorService', () => {
    let prompt: MockedObject<ConflictPromptService>;
    let undo: MockedObject<UndoService>;
    let executor: ClipboardPasteExecutorService;
    let clipboard: ExplorerClipboardService;
    let connector: ReturnType<typeof fakeConnector>;
    let copyMove: MockedObject<FileCopyMoveService>;
    let succeeded: Subject<any>;
    let messages: MockedObject<AppMessagesService>;
    let analytics: MockedObject<AnalyticsService>;
    let s3LocalConnectionService: MockedObject<S3LocalConnectionService>;
    let hostAccess: MockedObject<HostAccessService>;

    const sd = { connectionId: 'c', rootId: 'b' } as any;
    const other = { connectionId: 'other', rootId: 'b' } as any;
    const otherBucket = { connectionId: 'c', rootId: 'b2' } as any;
    const file = (key: string): ExplorerItem => ({ id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop(), isFolder: false, extension: '' });
    const folder = (key: string): ExplorerItem => ({ id: key, parentId: parentOf(key), displayPath: key, name: key.replace(/\/$/, '').split('/').pop(), isFolder: true, extension: '' });
    const descriptorFor = (item: ExplorerItem, action: 'move' | 'copy', storageDescriptor: any = sd): any => ({ sourceStorageDescriptor: storageDescriptor, copyMoveItemsHandle: { sourceItem: item, action } });

    beforeEach(() => {
        clipboard = new ExplorerClipboardService();
        succeeded = new Subject<any>();
        copyMove = spyObj<FileCopyMoveService>('FileCopyMoveService', ['copyMove'], { itemSucceeded$: succeeded });
        copyMove.copyMove.mockResolvedValue(true);
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showWarn', 'showInfo', 'showError']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackClipboardPaste']);
        s3LocalConnectionService = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['getConnectionNonObservable']);
        s3LocalConnectionService.getConnectionNonObservable.mockResolvedValue({ connectionId: 'destination-record' } as any);
        hostAccess = spyObj<HostAccessService>('HostAccessService', ['ensureFor']);
        hostAccess.ensureFor.mockResolvedValue(true);
        connector = fakeConnector();
        prompt = spyObj<ConflictPromptService>('ConflictPromptService', ['ask']);
        undo = spyObj<UndoService>('UndoService', ['flush']);
        undo.flush.mockReturnValue(null);
        executor = new ClipboardPasteExecutorService(clipboard, copyMove, messages, analytics, s3LocalConnectionService, hostAccess, fakeRegistry(connector), new WritePreflightService(fakeRegistry(connector), prompt), undo, new FolderDeletions());
    });

    // The relay caches one client per batch and frees it only here. A paste that never
    // releases strands one for the session, whatever the clipboard held.
    it('frees the batch once every transfer in it has settled', async () => {
        let finish: () => void;
        copyMove.copyMove.mockReturnValue(new Promise<boolean>(r => finish = () => r(true)));
        clipboard.set(sd, [file('a.txt')], 'copy');

        await executor.paste({ storageDescriptor: sd, prefix: 'target/' });
        expect(connector.releaseBatch).not.toHaveBeenCalled();

        finish();
        await Promise.resolve();
        await Promise.resolve();

        const batchId = vi.mocked(copyMove.copyMove).mock.lastCall[0].batchId;
        expect(connector.releaseBatch).toHaveBeenCalledTimes(1);
        expect(connector.releaseBatch).toHaveBeenCalledWith(batchId);
    });

    it('does nothing when the clipboard is empty', async () => {
        await executor.paste({ storageDescriptor: sd, prefix: 'target/' });
        expect(copyMove.copyMove).not.toHaveBeenCalled();
    });

    it('dispatches one transfer per held item', async () => {
        clipboard.set(sd, [file('a/x.txt'), file('a/y.txt')], 'copy');
        await executor.paste({ storageDescriptor: sd, prefix: 'target/' });
        expect(copyMove.copyMove).toHaveBeenCalledTimes(2);
    });

    it('passes the clipboard storage as source and the destination as destination', async () => {
        clipboard.set(sd, [file('a/x.txt')], 'copy');

        await executor.paste({ storageDescriptor: otherBucket, prefix: 'target/' });

        const arg = vi.mocked(copyMove.copyMove).mock.lastCall[0];
        expect(arg.sourceStorageDescriptor).toBe(sd);
        expect(arg.destinationStorageDescriptor).toBe(otherBucket);
        expect(arg.copyMoveItemsHandle).toEqual({ sourceItem: file('a/x.txt'), action: 'copy' });
        expect(arg.destinationPrefix).toBe('target/');
    });

    it('leaves a copy on the clipboard so it can be pasted again', async () => {
        clipboard.set(sd, [file('a/x.txt')], 'copy');
        await executor.paste({ storageDescriptor: sd, prefix: 'target/' });
        expect(clipboard.contents.items).toEqual([file('a/x.txt')]);
    });

    it('clears a cut once its transfers succeed', async () => {
        clipboard.set(sd, [file('a/x.txt')], 'move');
        await executor.paste({ storageDescriptor: sd, prefix: 'target/' });
        expect(clipboard.contents).toBeNull();
    });

    describe('refusals', () => {

        it('does not dispatch an item that is already in the destination', async () => {
            clipboard.set(sd, [file('a/x.txt')], 'copy');

            await executor.paste({ storageDescriptor: sd, prefix: 'a/' });

            expect(copyMove.copyMove).not.toHaveBeenCalled();
            expect(messages.showWarn).toHaveBeenCalled();
        });

        it('raises one toast for a batch, not one per item', async () => {
            clipboard.set(sd, [file('a/x.txt'), file('a/y.txt')], 'copy');
            await executor.paste({ storageDescriptor: sd, prefix: 'a/' });
            expect(messages.showWarn).toHaveBeenCalledTimes(1);
        });

        it('dispatches the survivors and re-seats only the refused on a cut', async () => {
            clipboard.set(sd, [folder('a/'), file('b/y.txt')], 'move');

            await executor.paste({ storageDescriptor: sd, prefix: 'a/' });

            expect(copyMove.copyMove).toHaveBeenCalledTimes(1);
            expect(vi.mocked(copyMove.copyMove).mock.lastCall[0].copyMoveItemsHandle.sourceItem)
                .toEqual(file('b/y.txt'));
            expect(clipboard.contents.items).toEqual([folder('a/')]);
        });

        // Both sides must be in id-space, or a scoped connection mis-partitions and
        // clears the cut unmoved.
        it('refuses on a scoped connection, where relative and absolute differ', async () => {
            const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' } as any;
            const held: ExplorerItem = { id: 'team/a/x.txt', parentId: 'team/a/',
                displayPath: 'a/x.txt',
                name: 'x.txt', isFolder: false, extension: '' };
            clipboard.set(scoped, [held], 'move');

            await executor.paste({ storageDescriptor: scoped, prefix: 'team/a/' });

            expect(copyMove.copyMove).not.toHaveBeenCalled();
            expect(clipboard.contents.items).toEqual([held]);
        });

        it('leaves a fully-refused cut on the clipboard', async () => {
            clipboard.set(sd, [file('a/x.txt')], 'move');
            await executor.paste({ storageDescriptor: sd, prefix: 'a/' });
            expect(clipboard.contents.items).toEqual([file('a/x.txt')]);
        });
    });

    describe('holding a cut until it succeeds', () => {

        it('keeps a cut whose transfer failed', async () => {
            copyMove.copyMove.mockResolvedValue(false);
            clipboard.set(sd, [file('a/x.txt')], 'move');

            await executor.paste({ storageDescriptor: sd, prefix: 'target/' });

            expect(clipboard.contents.items).toEqual([file('a/x.txt')]);
            expect(clipboard.contents.action).toBe('move');
        });

        it('keeps only the items that failed', async () => {
            copyMove.copyMove.mockImplementation((d: any) => Promise.resolve(d.copyMoveItemsHandle.sourceItem.id !== 'a/y.txt'));
            clipboard.set(sd, [file('a/x.txt'), file('a/y.txt')], 'move');

            await executor.paste({ storageDescriptor: sd, prefix: 'target/' });

            expect(clipboard.contents.items).toEqual([file('a/y.txt')]);
        });

        // A refused item never reaches a transfer, so it is held for the same reason
        // a failed one is.
        it('re-seats the refused alongside the failed', async () => {
            copyMove.copyMove.mockResolvedValue(false);
            clipboard.set(sd, [folder('a/'), file('b/y.txt')], 'move');

            await executor.paste({ storageDescriptor: sd, prefix: 'a/' });

            expect(clipboard.contents.items).toEqual([folder('a/'), file('b/y.txt')]);
        });

        // Gated on the dispatch itself, not on a microtask count: paste() awaits twice
        // before it dispatches, so `await Promise.resolve()` resumes while it is still
        // parked and the assertion would pass against the old code too.
        it('does not clear the clipboard before the transfers settle', async () => {
            let release!: (ok: boolean) => void;
            let dispatched!: () => void;
            const dispatchedOnce = new Promise<void>(resolve => { dispatched = resolve; });
            copyMove.copyMove.mockImplementation(() => {
                dispatched();
                return new Promise<boolean>(resolve => { release = resolve; });
            });
            clipboard.set(sd, [file('a/x.txt')], 'move');

            const pasting = executor.paste({ storageDescriptor: sd, prefix: 'target/' });
            await dispatchedOnce;
            expect(clipboard.contents).not.toBeNull();

            release(true);
            await pasting;
            expect(clipboard.contents).toBeNull();
        });

        it('leaves a newer cut alone when an older paste fails', async () => {
            let release!: (ok: boolean) => void;
            let dispatched!: () => void;
            const dispatchedOnce = new Promise<void>(resolve => { dispatched = resolve; });
            copyMove.copyMove.mockImplementation(() => {
                dispatched();
                return new Promise<boolean>(resolve => { release = resolve; });
            });
            clipboard.set(sd, [file('a/x.txt')], 'move');

            const pasting = executor.paste({ storageDescriptor: sd, prefix: 'target/' });
            await dispatchedOnce;
            clipboard.set(sd, [file('c/z.txt')], 'move');

            release(false);
            await pasting;

            expect(clipboard.contents.items).toEqual([file('c/z.txt')]);
        });

        it('ignores a second paste of the same hold while it is in flight', async () => {
            let release!: (ok: boolean) => void;
            let dispatched!: () => void;
            const dispatchedOnce = new Promise<void>(resolve => { dispatched = resolve; });
            let calls = 0;
            // Only the first dispatch is held open. Holding the second one too makes
            // removing the guard deadlock the test instead of failing its assertion.
            copyMove.copyMove.mockImplementation(() => {
                if (++calls > 1) {
                    return Promise.resolve(true);
                }
                dispatched();
                return new Promise<boolean>(resolve => { release = resolve; });
            });
            clipboard.set(sd, [file('a/x.txt')], 'move');

            const pasting = executor.paste({ storageDescriptor: sd, prefix: 'target/' });
            await dispatchedOnce;
            await executor.paste({ storageDescriptor: sd, prefix: 'other/' });

            expect(copyMove.copyMove).toHaveBeenCalledTimes(1);
            release(true);
            await pasting;
        });

        // The Paste affordances follow clipboard contents, so blocking a different
        // hold would make an enabled button do nothing.
        it('still pastes a different hold made during an in-flight move', async () => {
            let release!: (ok: boolean) => void;
            let dispatched!: () => void;
            const dispatchedOnce = new Promise<void>(resolve => { dispatched = resolve; });
            copyMove.copyMove.mockImplementation(() => {
                dispatched();
                return new Promise<boolean>(resolve => { release = resolve; });
            });
            clipboard.set(sd, [file('a/x.txt')], 'move');
            const pasting = executor.paste({ storageDescriptor: sd, prefix: 'target/' });
            await dispatchedOnce;

            copyMove.copyMove.mockResolvedValue(true);
            clipboard.set(sd, [file('c/z.txt')], 'copy');
            await executor.paste({ storageDescriptor: sd, prefix: 'target/' });

            expect(copyMove.copyMove).toHaveBeenCalledTimes(2);
            release(true);
            await pasting;
        });

        // The guard releases at a copy's early return, not when its transfers finish.
        it('pastes a copy a second time after the first completes', async () => {
            clipboard.set(sd, [file('a/x.txt')], 'copy');

            await executor.paste({ storageDescriptor: sd, prefix: 'target/' });
            await executor.paste({ storageDescriptor: sd, prefix: 'target/' });

            expect(copyMove.copyMove).toHaveBeenCalledTimes(2);
        });
    });

    describe('another connection', () => {

        it('dispatches a copy and says nothing', async () => {
            clipboard.set(sd, [file('a/x.txt')], 'copy');

            await executor.paste({ storageDescriptor: other, prefix: 'target/' });

            expect(copyMove.copyMove).toHaveBeenCalled();
            expect(messages.showInfo).not.toHaveBeenCalled();
        });

        it('leaves the clipboard loaded so the user can paste somewhere else', async () => {
            clipboard.set(sd, [file('a/x.txt')], 'move');
            await executor.paste({ storageDescriptor: other, prefix: 'target/' });
            expect(clipboard.contents.items).toEqual([file('a/x.txt')]);
        });

        it('records the cross-connection paste', async () => {
            clipboard.set(sd, [file('a/x.txt')], 'copy');

            await executor.paste({ storageDescriptor: other, prefix: 'target/' });

            expect(analytics.trackClipboardPaste).toHaveBeenCalledTimes(1);

            expect(analytics.trackClipboardPaste).toHaveBeenCalledWith('copy', true);
            expect(copyMove.copyMove).toHaveBeenCalled();
        });

        it('refuses a folder into itself where both reach one bucket, and pastes the rest', async () => {
            connector.sameBucket!.mockReturnValue(of(true));
            clipboard.set(sd, [folder('a/'), file('b/y.txt')], 'copy');

            await executor.paste({ storageDescriptor: other, prefix: 'a/z/' });

            expect(copyMove.copyMove).toHaveBeenCalledTimes(1);
            expect(vi.mocked(copyMove.copyMove).mock.lastCall[0].copyMoveItemsHandle.sourceItem).toEqual(file('b/y.txt'));
            expect(messages.showWarn).toHaveBeenCalledWith(expect.stringContaining('a folder cannot be copied into itself'));
        });

        it('refuses a cut, and says what to do instead', async () => {
            clipboard.set(sd, [file('a/x.txt')], 'move');

            await executor.paste({ storageDescriptor: other, prefix: 'target/' });

            expect(copyMove.copyMove).not.toHaveBeenCalled();
            expect(messages.showInfo).toHaveBeenCalledWith("Cut items can't be pasted into a different connection. Copy them instead, then delete the originals.");
        });
    });

    describe('the destination host grant', () => {

        it('ensures the destination grant before dispatching', async () => {
            clipboard.set(sd, [file('a/x.txt')], 'copy');

            await executor.paste({ storageDescriptor: other, prefix: '' });

            expect(hostAccess.ensureFor).toHaveBeenCalled();
            expect(copyMove.copyMove).toHaveBeenCalled();
        });

        it('toasts and keeps the hold when the grant check throws', async () => {
            hostAccess.ensureFor.mockRejectedValue(new Error('storage unavailable'));
            clipboard.set(sd, [file('a/x.txt')], 'move');

            await executor.paste({ storageDescriptor: sd, prefix: 'b/' });

            expect(messages.showError).toHaveBeenCalled();
            expect(copyMove.copyMove).not.toHaveBeenCalled();
            expect(clipboard.contents).not.toBeNull();
        });

        // Losing a hold to a declined prompt is the worst outcome.
        it('aborts without dispatching or clearing when the grant is declined', async () => {
            hostAccess.ensureFor.mockResolvedValue(false);
            clipboard.set(sd, [file('a/x.txt')], 'move');

            await executor.paste({ storageDescriptor: sd, prefix: 'b/' });

            expect(copyMove.copyMove).not.toHaveBeenCalled();
            expect(clipboard.contents).not.toBeNull();
        });

        it('skips the grant when the destination has no local record', async () => {
            s3LocalConnectionService.getConnectionNonObservable.mockResolvedValue(null);
            clipboard.set(sd, [file('a/x.txt')], 'copy');

            await executor.paste({ storageDescriptor: sd, prefix: 'target/' });

            expect(hostAccess.ensureFor).not.toHaveBeenCalled();
            expect(copyMove.copyMove).toHaveBeenCalled();
        });
    });

    it('records a paste once per action, not once per item', async () => {
        clipboard.set(sd, [file('a/x.txt'), file('a/y.txt')], 'copy');

        await executor.paste({ storageDescriptor: sd, prefix: 'target/' });

        expect(analytics.trackClipboardPaste).toHaveBeenCalledTimes(1);

        expect(analytics.trackClipboardPaste).toHaveBeenCalledWith('copy', false);
    });

    describe('dropping a clipboard item once its retry succeeds', () => {

        it('drops a held cut item when its move succeeds', () => {
            clipboard.set(sd, [file('a/x.txt')], 'move');

            succeeded.next(descriptorFor(file('a/x.txt'), 'move'));

            expect(clipboard.contents).toBeNull();
        });

        it('leaves a held copy item alone when it succeeds', () => {
            clipboard.set(sd, [file('a/x.txt')], 'copy');

            succeeded.next(descriptorFor(file('a/x.txt'), 'copy'));

            expect(clipboard.contents.items).toEqual([file('a/x.txt')]);
        });

        // A drag-move does not touch the clipboard, so a move descriptor can arrive
        // while a COPY is held.
        it('keeps a copy hold a copy when a drag moves one of its items', () => {
            clipboard.set(sd, [file('a/x.txt'), file('a/y.txt')], 'copy');

            succeeded.next(descriptorFor(file('a/x.txt'), 'move'));

            expect(clipboard.contents.action).toBe('copy');
            expect(clipboard.contents.items).toEqual([file('a/y.txt')]);
        });

        it('leaves an item with the same id on another storage', () => {
            clipboard.set(other, [file('a/x.txt')], 'move');

            succeeded.next(descriptorFor(file('a/x.txt'), 'move', sd));

            expect(clipboard.contents.items).toEqual([file('a/x.txt')]);
        });

        // Asserting only that nothing changed cannot catch this: the throw happens inside
        // a Subject subscriber, where RxJS reports it asynchronously and Jasmine never
        // sees it -- while the observer is unsubscribed and every later drop is dead.
        it('keeps working after an emission arrives with nothing held', () => {
            succeeded.next(descriptorFor(file('a/x.txt'), 'move'));
            expect(clipboard.contents).toBeNull();

            clipboard.set(sd, [file('a/y.txt')], 'move');
            succeeded.next(descriptorFor(file('a/y.txt'), 'move'));

            expect(clipboard.contents).toBeNull();
        });

        it('still refuses a second paste mid-batch after a drop', async () => {
            const releases: ((ok: boolean) => void)[] = [];
            let dispatched!: () => void;
            const dispatchedOnce = new Promise<void>(resolve => { dispatched = resolve; });
            copyMove.copyMove.mockImplementation(() => {
                dispatched();
                return new Promise<boolean>(resolve => releases.push(resolve));
            });
            clipboard.set(sd, [file('a/x.txt'), file('a/y.txt')], 'move');

            const pasting = executor.paste({ storageDescriptor: sd, prefix: 'target/' });
            await dispatchedOnce;
            expect(copyMove.copyMove).toHaveBeenCalledTimes(2);

            succeeded.next(descriptorFor(file('a/x.txt'), 'move'));
            const heldAfterDrop = clipboard.contents;

            await executor.paste({ storageDescriptor: sd, prefix: 'other/' });

            expect(clipboard.contents).toBe(heldAfterDrop);
            expect(copyMove.copyMove).toHaveBeenCalledTimes(2);

            releases.forEach(release => release(true));
            await pasting;
        });

        it('allows a paste again once the batch settles', async () => {
            const releases: ((ok: boolean) => void)[] = [];
            let dispatched!: () => void;
            const dispatchedOnce = new Promise<void>(resolve => { dispatched = resolve; });
            copyMove.copyMove.mockImplementation(() => {
                dispatched();
                return new Promise<boolean>(resolve => releases.push(resolve));
            });
            clipboard.set(sd, [file('a/x.txt'), file('a/y.txt')], 'move');

            const pasting = executor.paste({ storageDescriptor: sd, prefix: 'target/' });
            await dispatchedOnce;
            succeeded.next(descriptorFor(file('a/x.txt'), 'move'));

            // Both settle as failures, so the batch leaves something held either way --
            // isolating the in-flight guard from "nothing left to paste".
            releases.forEach(release => release(false));
            await pasting;
            expect(clipboard.contents).not.toBeNull();

            copyMove.copyMove.mockResolvedValue(true);
            await executor.paste({ storageDescriptor: sd, prefix: 'other/' });

            // Not a fixed count: how many items remain depends on whether the drop
            // landed, only whether the guard let a new dispatch through at all.
            expect(vi.mocked(copyMove.copyMove).mock.calls.length).toBeGreaterThan(2);
        });
    });

    describe('transfer without the clipboard', () => {

        it('dispatches a copy per item as paste does, and leaves the clipboard as it was', async () => {
            const items = [file('a/x.txt'), file('a/y.txt')];
            clipboard.set(sd, items, 'copy');
            await executor.paste({ storageDescriptor: otherBucket, prefix: 'target/' });
            const pasted = vi.mocked(copyMove.copyMove).mock.calls.map(([d]) => ({ ...d, batchId: undefined }));
            clipboard.clear();
            copyMove.copyMove.mockClear();

            await executor.transfer({ storageDescriptor: sd, items, action: 'copy' }, { storageDescriptor: otherBucket, prefix: 'target/' });
            expect(vi.mocked(copyMove.copyMove).mock.calls.map(([d]) => ({ ...d, batchId: undefined }))).toEqual(pasted);
            expect(clipboard.contents).toBeNull();

            clipboard.set(other, [file('z.txt')], 'move');
            const held = clipboard.contents;
            await executor.transfer({ storageDescriptor: sd, items, action: 'copy' }, { storageDescriptor: otherBucket, prefix: 'target/' });
            expect(clipboard.contents).toBe(held);
        });

        it('leaves a held cut alone when a move succeeds', async () => {
            clipboard.set(other, [file('z.txt')], 'move');
            const held = clipboard.contents;

            await executor.transfer({ storageDescriptor: sd, items: [file('a/x.txt')], action: 'move' }, { storageDescriptor: sd, prefix: 'target/' });

            expect(copyMove.copyMove).toHaveBeenCalledTimes(1);
            expect(clipboard.contents).toBe(held);
        });

        it('refuses a move into another connection, and says what to do instead', async () => {
            await executor.transfer({ storageDescriptor: sd, items: [file('a/x.txt')], action: 'move' }, { storageDescriptor: other, prefix: 'target/' });

            expect(copyMove.copyMove).not.toHaveBeenCalled();
            expect(messages.showInfo).toHaveBeenCalledTimes(1);
            expect(messages.showInfo).toHaveBeenCalledWith("Items can't be moved to a different connection. Copy them instead, then delete the originals.");
        });

        it('reports refused items as a copy or a move, not a paste', async () => {
            await executor.transfer({ storageDescriptor: sd, items: [folder('a/'), file('b/y.txt')], action: 'copy' }, { storageDescriptor: sd, prefix: 'a/' });
            expect(messages.showWarn).toHaveBeenCalledTimes(1);
            expect(messages.showWarn).toHaveBeenCalledWith(expect.stringMatching(/^Cannot copy a — /));
            expect(copyMove.copyMove).toHaveBeenCalledTimes(1);

            messages.showWarn.mockClear();
            await executor.transfer({ storageDescriptor: sd, items: [folder('a/'), folder('a/b/')], action: 'move' }, { storageDescriptor: sd, prefix: 'a/b/' });
            expect(messages.showWarn).toHaveBeenCalledTimes(1);
            expect(messages.showWarn).toHaveBeenCalledWith(expect.stringMatching(/^2 items not moved — /));
        });

        it('is not recorded as a paste', async () => {
            await executor.transfer({ storageDescriptor: sd, items: [file('a/x.txt')], action: 'copy' }, { storageDescriptor: other, prefix: 'target/' });
            await executor.transfer({ storageDescriptor: sd, items: [file('a/x.txt')], action: 'move' }, { storageDescriptor: other, prefix: 'target/' });

            expect(analytics.trackClipboardPaste).not.toHaveBeenCalled();
        });
    });

    describe('a name the destination already holds', () => {
        beforeEach(() => {
            connector.listItems.mockReturnValue(of({ rows: [file('target/a.txt')] }));
        });

        it('pastes nothing and keeps the cut when the user cancels', async () => {
            prompt.ask.mockResolvedValue(null);
            clipboard.set(sd, [file('a.txt')], 'move');

            await executor.paste({ storageDescriptor: sd, prefix: 'target/' });

            expect(copyMove.copyMove).not.toHaveBeenCalled();
            expect(clipboard.contents?.items.length).toBe(1);
        });

        it('hands the plan to every item of the paste', async () => {
            prompt.ask.mockResolvedValue(new Map([['target/a.txt', 'keepBoth']]));
            clipboard.set(sd, [file('a.txt'), file('b.txt')], 'copy');

            await executor.paste({ storageDescriptor: sd, prefix: 'target/' });

            const plans = vi.mocked(copyMove.copyMove).mock.calls.map(([descriptor]) => descriptor.plan);
            expect(plans.length).toBe(2);
            expect(plans[0]).toBe(plans[1]);
            expect(plans[0].renames.get('target/a.txt')).toBe('target/a (1).txt');
        });
    });
});
