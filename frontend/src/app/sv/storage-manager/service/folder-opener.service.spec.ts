import { DefaultUrlSerializer, Router } from '@angular/router';
import { firstValueFrom, of } from 'rxjs';
import { FolderOpener } from './folder-opener.service';
import { ExplorerPanesService } from './explorer-panes.service';
import { S3StateService } from './s3-state.service';
import { S3BackendConnectionService } from '../connectors/s3/backend/s3-backend-connection.service';

describe('FolderOpener', () => {
    const connections = [{ connectionId: 'c-1', bucketPath: '' }, { connectionId: 'c-2', bucketPath: 'media/team/' }];
    let panes: { openAt: ReturnType<typeof vi.fn>; showAt: ReturnType<typeof vi.fn>; whenHydrated: Promise<void> };
    let router: { navigate: ReturnType<typeof vi.fn>; url: string; parseUrl: (url: string) => unknown };
    let opener: FolderOpener;

    beforeEach(() => {
        panes = { openAt: vi.fn(), showAt: vi.fn(), whenHydrated: Promise.resolve() };
        router = { navigate: vi.fn(() => Promise.resolve(true)), url: '/connections', parseUrl: url => new DefaultUrlSerializer().parse(url) };
        opener = new FolderOpener(
            { getConnections: () => of(connections) } as unknown as S3BackendConnectionService,
            panes as unknown as ExplorerPanesService,
            { whenReady: () => Promise.resolve(), saveActiveView: vi.fn() } as unknown as S3StateService,
            router as unknown as Router,
        );
    });

    const settled = () => new Promise(resolve => setTimeout(resolve));

    it('replaces the workspace by default', async () => {
        expect(await firstValueFrom(opener.open('c-1', 'photos', 'a/'))).toBe('opened');
        await settled();
        expect(panes.openAt).toHaveBeenCalledWith({ connectionId: 'c-1', rootId: 'photos', accountConnection: true }, 'a/');
        expect(panes.showAt).not.toHaveBeenCalled();
        expect(router.navigate).toHaveBeenCalledWith(['s3-explorer'], { replaceUrl: false });
    });

    // The assistant's links: the other panes stay.
    it('shows a folder in the focused pane or a new one, keeping the workspace, under a scoped root', async () => {
        await firstValueFrom(opener.open('c-1', 'photos', 'a/', { pane: 'focused' }));
        await firstValueFrom(opener.open('c-2', 'media', 'team/x/', { pane: 'new' }));
        await settled();
        expect(panes.openAt).not.toHaveBeenCalled();
        expect(panes.showAt.mock.calls).toEqual([
            [{ connectionId: 'c-1', rootId: 'photos', accountConnection: true }, 'a/', false, { id: 'a/', view: false }],
            [{ connectionId: 'c-2', rootId: 'media', accountConnection: true, rootPrefix: 'team/' }, 'team/x/', true, { id: 'team/x/', view: false }],
        ]);
    });

    it('hands the pane the item to reveal, and whether to open it', async () => {
        await firstValueFrom(opener.open('c-1', 'photos', 'a/', { pane: 'focused', reveal: { id: 'a/b.txt', view: true } }));
        await settled();
        expect(panes.showAt).toHaveBeenCalledWith({ connectionId: 'c-1', rootId: 'photos', accountConnection: true }, 'a/', false, { id: 'a/b.txt', view: true });
    });

    // A navigation from the explorer to itself drops ?path=, which a lone pane follows to the root.
    it('does not navigate when already in the explorer, and does elsewhere', async () => {
        router.url = '/s3-explorer?path=old%2F';
        await firstValueFrom(opener.open('c-1', 'photos', 'a/', { pane: 'focused' }));
        await settled();
        expect(router.navigate).not.toHaveBeenCalled();

        router.url = '/connections';
        await firstValueFrom(opener.open('c-1', 'photos', 'a/', { pane: 'focused' }));
        await settled();
        expect(router.navigate).toHaveBeenCalledWith(['s3-explorer'], { replaceUrl: false });
    });

    it('opens nothing for a connection the user does not have', async () => {
        expect(await firstValueFrom(opener.open('gone', 'photos', '', { pane: 'focused' }))).toBe('connectionGone');
        await settled();
        expect(panes.showAt).not.toHaveBeenCalled();
        expect(router.navigate).not.toHaveBeenCalled();
    });
});
