import { firstValueFrom, Observable, of, throwError } from 'rxjs';
import type { Connector } from '../../connectors/connector';
import type { ExplorerItem } from '../../common/explorer-item';
import { revealTarget } from './reveal-target';

describe('revealTarget', () => {
    const scope = { connectionId: 'c', rootId: 'b' };
    const file = (id: string) => ({ id, name: id.split('/').pop(), isFolder: false }) as ExplorerItem;
    const folder = (id: string) => ({ id, name: id, isFolder: true }) as ExplorerItem;

    /** A connector that describes only what `there` holds, and records what it was asked. */
    function connector(there: Record<string, ExplorerItem>, fails = false): Connector & { asked: string[] } {
        const asked: string[] = [];
        return {
            asked,
            item: (_scope: unknown, id: string): Observable<ExplorerItem | undefined> => {
                asked.push(id);
                return fails ? throwError(() => new Error('offline')) : of(there[id]);
            },
        } as unknown as Connector & { asked: string[] };
    }

    it('opens the root without a lookup', async () => {
        const c = connector({});
        expect(await firstValueFrom(revealTarget(c, scope, ''))).toEqual({ kind: 'folder', folderId: '' });
        expect(c.asked).toEqual([]);
    });

    it('tells a file from a folder written without its slash', async () => {
        const c = connector({ 'a/b.txt': file('a/b.txt'), 'a/docs': folder('a/docs/') });
        expect(await firstValueFrom(revealTarget(c, scope, 'a/b.txt'))).toEqual({ kind: 'file', item: file('a/b.txt') });
        expect(await firstValueFrom(revealTarget(c, scope, 'a/docs'))).toEqual({ kind: 'folder', folderId: 'a/docs/' });
    });

    it('lands something gone on the nearest folder still there, the root at worst', async () => {
        const c = connector({ 'a/': folder('a/') });
        expect(await firstValueFrom(revealTarget(c, scope, 'a/old/gone.txt'))).toEqual({ kind: 'missing', folderId: 'a/' });
        expect(c.asked).toEqual(['a/old/gone.txt', 'a/old/', 'a/']);
        expect(await firstValueFrom(revealTarget(connector({}), scope, 'x/y/'))).toEqual({ kind: 'missing', folderId: '' });
    });

    // Only the connector's own "nothing there" is gone: a refusal or no lookup at all is unknown,
    // and nothing is paged for, since running out of pages proves nothing.
    it('calls nothing gone that the connector cannot describe', async () => {
        const noLookup = { listItemsPage: vi.fn() } as unknown as Connector;
        expect(await firstValueFrom(revealTarget(noLookup, scope, 'a/b.txt'))).toEqual({ kind: 'unknown', folderId: 'a/' });
        expect((noLookup as unknown as { listItemsPage: ReturnType<typeof vi.fn> }).listItemsPage).not.toHaveBeenCalled();
    });

    it('stays inside a scoped connection\'s root', async () => {
        const c = connector({});
        expect(await firstValueFrom(revealTarget(c, scope, '', 'team/'))).toEqual({ kind: 'folder', folderId: 'team/' });
        expect(await firstValueFrom(revealTarget(c, scope, 'other/x.txt', 'team/'))).toEqual({ kind: 'folder', folderId: 'team/' });
        expect(await firstValueFrom(revealTarget(c, scope, 'team/a/gone.txt', 'team/'))).toEqual({ kind: 'missing', folderId: 'team/' });
        expect(c.asked).toEqual(['team/a/gone.txt', 'team/a/']);
    });

    it('goes where the link says when the lookup fails', async () => {
        expect(await firstValueFrom(revealTarget(connector({}, true), scope, 'a/b.txt'))).toEqual({ kind: 'unknown', folderId: 'a/' });
        expect(await firstValueFrom(revealTarget(connector({}, true), scope, 'a/c/'))).toEqual({ kind: 'unknown', folderId: 'a/c/' });
    });
});
