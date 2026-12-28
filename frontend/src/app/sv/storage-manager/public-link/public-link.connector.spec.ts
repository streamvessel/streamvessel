import type { MockedObject } from 'vitest';
import { of } from 'rxjs';
import { PublicLinkApiService } from './public-link-api.service';
import { PublicLinkConnector, publicItemRow, publicLinkScope } from './public-link.connector';
import { effectiveCapabilities } from '../connectors/capabilities';
import { UnsupportedByConnector } from '../service/dto/unsupported-by-connector';
import { spyObj } from '../../../../testing/spy-obj';

describe('PublicLinkConnector', () => {
    let api: MockedObject<PublicLinkApiService>;
    let connector: PublicLinkConnector;
    const scope = publicLinkScope('svpl_t');

    beforeEach(() => {
        api = spyObj<PublicLinkApiService>('PublicLinkApiService', ['listFolder', 'fileUrl']);
        connector = new PublicLinkConnector(api);
    });

    it('lets a visitor view and download, and nothing else', () => {
        const row = publicItemRow({ path: 'a.txt', folder: false, size: 1, lastModified: null });
        const caps = effectiveCapabilities(connector.capabilities(), connector.itemCapabilities(row));
        expect(caps.view).toBe(true);
        expect(caps.download).toBe(true);
        expect(caps.editText || caps.delete || caps.rename || caps.copy || caps.move || caps.properties).toBe(false);
        expect(caps.share).toBe('none');
    });

    it('turns a shared folder\'s rows into explorer items keyed by their relative path', () => {
        expect(publicItemRow({ path: 'docs/sub/', folder: true, size: null, lastModified: null })).toEqual(expect.objectContaining({
            id: 'docs/sub/', parentId: 'docs/', name: 'sub', isFolder: true, extension: '',
        }));
        expect(publicItemRow({ path: 'docs/r.PDF', folder: false, size: 9, lastModified: '2026-01-01' })).toEqual(expect.objectContaining({
            id: 'docs/r.PDF', parentId: 'docs/', name: 'r.PDF', isFolder: false, size: 9,
        }));
    });

    it('asks the backend for a file link with the token in place of a connection', async () => {
        api.fileUrl.mockReturnValue(of('https://bucket/x'));
        connector.streamingUrl(scope, 'docs/a.png').subscribe(url => {
            expect(url).toBe('https://bucket/x');
            expect(api.fileUrl).toHaveBeenCalledWith('svpl_t', 'docs/a.png');
            ;
        });
    });

    it('asks for the inline link for a tab', async () => {
        api.fileUrl.mockReturnValue(of('https://bucket/inline'));
        connector.tabUrl(scope, '').subscribe(() => {
            expect(api.fileUrl).toHaveBeenCalledWith('svpl_t', '', true);
            ;
        });
    });

    it('lists a page of the shared folder', async () => {
        api.listFolder.mockReturnValue(of({
            items: [{ path: 'a/', folder: true, size: null, lastModified: null },
                { path: 'b.txt', folder: false, size: 3, lastModified: null }],
            nextContinuationToken: 'next',
        }));
        connector.listItemsPage(scope, '', { foldersOnly: true }).subscribe(page => {
            expect(page.rows.map(r => r.id)).toEqual(['a/']);
            expect(page.nextToken).toBe('next');
            ;
        });
    });

    it('refuses every change', async () => {
        connector.delete(scope, 'a.txt').subscribe({
            error: err => {
                expect(err).toEqual(expect.any(UnsupportedByConnector));
                ;
            },
        });
    });
});
