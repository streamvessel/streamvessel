import { EMPTY, firstValueFrom, of, throwError } from 'rxjs';
import { findItem, FIND_ITEM_MAX_PAGES } from './find-item';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { ExplorerItem } from '../../common/explorer-item';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { UnsupportedOnTarget } from '../../service/dto/unsupported-on-target';

describe('findItem', () => {
    const scope = { connectionId: 'c1', rootId: 'b' } as any;
    const row = (id: string, extra: Partial<ExplorerItem> = {}): ExplorerItem => ({
        id, parentId: 'docs/', name: id.replace(/\/$/, '').split('/').pop(), displayPath: id,
        isFolder: id.endsWith('/'), extension: '', ...extra,
    });

    describe('where the connector describes one item', () => {
        it('answers with its row in one lookup, never paging the folder', async () => {
            const connector = fakeConnector();
            connector.item.mockReturnValue(of(row('docs/a.md', { size: 12, permission: 'READ' as any })));

            const item = await firstValueFrom(findItem(connector, scope, 'docs/a.md'));

            expect(connector.item).toHaveBeenCalledTimes(1);

            expect(connector.item).toHaveBeenCalledWith(scope, 'docs/a.md');
            expect(connector.listItemsPage).not.toHaveBeenCalled();
            expect(item.size).toBe(12);
            expect(item.permission).toBe('READ' as any);
        });

        it('takes its "nothing there" as the answer, however large the folder', async () => {
            const connector = fakeConnector();
            connector.item.mockReturnValue(of(undefined));

            expect(await firstValueFrom(findItem(connector, scope, 'docs/missing.md'))).toBeUndefined();
            expect(connector.listItemsPage).not.toHaveBeenCalled();
        });

        it('reads a lookup that completes without an answer as nothing there', async () => {
            const connector = fakeConnector();
            connector.item.mockReturnValue(EMPTY);

            expect(await firstValueFrom(findItem(connector, scope, 'docs/missing.md'))).toBeUndefined();
            expect(connector.listItemsPage).not.toHaveBeenCalled();
        });

        it('answers a folder a link names without its slash', async () => {
            const connector = fakeConnector();
            connector.item.mockReturnValue(of(row('docs/guide/')));

            expect((await firstValueFrom(findItem(connector, scope, 'docs/guide'))).isFolder).toBe(true);
        });

        it('hands a slashed id to the connector with its slash', async () => {
            const connector = fakeConnector();
            connector.item.mockReturnValue(of(row('docs/guide/')));

            expect((await firstValueFrom(findItem(connector, scope, 'docs/guide/'))).isFolder).toBe(true);
            expect(connector.item).toHaveBeenCalledTimes(1);
            expect(connector.item).toHaveBeenCalledWith(scope, 'docs/guide/');
        });

        it('pages the folder instead when the connector or the target refuses the lookup', async () => {
            for (const refusal of [new UnsupportedByConnector('item', 'github'), new UnsupportedOnTarget('describeObject', 'web')]) {
                const connector = fakeConnector();
                connector.item.mockReturnValue(throwError(() => refusal));
                connector.listItemsPage.mockReturnValue(of({ rows: [row('docs/a.md', { size: 3 })] }));

                const item = await firstValueFrom(findItem(connector, scope, 'docs/a.md'));

                expect(item.size, refusal.name).toBe(3);
                expect(connector.listItemsPage).toHaveBeenCalledWith(scope, 'docs/', undefined);
            }
        });

        it('fails with any other error rather than paging', async () => {
            const connector = fakeConnector();
            connector.item.mockReturnValue(throwError(() => new Error('Forbidden')));

            await expect(firstValueFrom(findItem(connector, scope, 'docs/a.md'))).rejects.toThrowError('Forbidden');
            expect(connector.listItemsPage).not.toHaveBeenCalled();
        });
    });

    describe('where the connector has no item lookup', () => {
        const paging = () => {
            const connector = fakeConnector();
            delete (connector as any).item;
            return connector;
        };

        it('answers with the row the parent folder lists, size and level included', async () => {
            const connector = paging();
            connector.listItemsPage.mockReturnValue(of({ rows: [row('docs/a.md', { size: 12, permission: 'READ' as any })] }));
            const item = await firstValueFrom(findItem(connector, scope, 'docs/a.md'));
            expect(connector.listItemsPage).toHaveBeenCalledWith(scope, 'docs/', undefined);
            expect(item.size).toBe(12);
            expect(item.permission).toBe('READ' as any);
        });

        it('reads the next page only while the item is not found, and stops at the cap', async () => {
            const connector = paging();
            connector.listItemsPage.mockImplementation((_s, _p, opts) => {
                const page = opts?.token ? Number(opts.token) : 1;
                return of({ rows: page === 3 ? [row('docs/c.md')] : [row(`docs/x${page}.md`)], nextToken: String(page + 1) });
            });
            expect((await firstValueFrom(findItem(connector, scope, 'docs/c.md'))).id).toBe('docs/c.md');
            expect(connector.listItemsPage).toHaveBeenCalledTimes(3);

            connector.listItemsPage.mockClear();
            expect(await firstValueFrom(findItem(connector, scope, 'docs/missing.md'))).toBeUndefined();
            expect(connector.listItemsPage).toHaveBeenCalledTimes(FIND_ITEM_MAX_PAGES);
        });

        // The page holds both `docs/guide` and `docs/guide/`.
        it('finds the folder alone for a slashed id, and the object first without the slash', async () => {
            const connector = paging();
            connector.listItemsPage.mockReturnValue(of({ rows: [row('docs/guide/'), row('docs/guide', { size: 7 })] }));

            expect((await firstValueFrom(findItem(connector, scope, 'docs/guide/'))).isFolder).toBe(true);
            const file = await firstValueFrom(findItem(connector, scope, 'docs/guide'));
            expect([file.isFolder, file.size]).toEqual([false, 7]);
        });

        it('answers nothing for a slashed id where only a file of that name is listed', async () => {
            const connector = paging();
            connector.listItemsPage.mockReturnValue(of({ rows: [row('docs/guide', { size: 7 })] }));

            expect(await firstValueFrom(findItem(connector, scope, 'docs/guide/'))).toBeUndefined();
        });

        it('finds a folder a link names without its slash', async () => {
            const connector = paging();
            connector.listItemsPage.mockReturnValue(of({ rows: [row('docs/guide/')] }));
            expect((await firstValueFrom(findItem(connector, scope, 'docs/guide'))).isFolder).toBe(true);
        });
    });
});
