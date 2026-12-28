import type { MockedObject } from 'vitest';
import { firstValueFrom, of, Subject, throwError } from 'rxjs';
import { CreateFolderActionExecutorService } from './create-folder-action-executor.service';
import { CreateFolderComponent } from './create-folder.component';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { AnalyticsService } from '../../../../service/analytics.service';
import { BucketSearchService } from '../../search/bucket-search.service';
import { S3Object } from '../../service/dto/s3-object';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ExplorerChange } from '../../common/explorer-change';
import { ActionOverlayService } from '../../file-actions/action-overlay.service';
import { ExplorerItem } from '../../common/explorer-item';
import { FolderDeletions } from '../../file-actions/delete-object/folder-deletions.service';
import { storageRef } from '../../common/connection-scope';
import { spyObj } from '../../../../../testing/spy-obj';

describe('CreateFolderActionExecutorService', () => {
    let service: CreateFolderActionExecutorService;
    let dialogs: MockedObject<DialogService>;
    let bucketSearch: MockedObject<BucketSearchService>;
    let s3Service: MockedObject<Connector>;
    let overlay: ActionOverlayService;
    let deletions: FolderDeletions;

    const created: S3Object = { key: 'team/photos/', bucket: 'b1', size: 0, lastModified: '' } as S3Object;
    const folder = (name: string): ExplorerItem => ({ id: `${name}/`, parentId: '', displayPath: `${name}/`, name, isFolder: true, extension: '' });

    beforeEach(() => {
        dialogs = spyObj<DialogService>('DialogService', ['open']);
        bucketSearch = spyObj<BucketSearchService>('BucketSearchService', ['invalidate']);
        s3Service = fakeConnector();
        s3Service.createFolder.mockReturnValue(of(created));
        overlay = new ActionOverlayService();
        deletions = new FolderDeletions();

        service = new CreateFolderActionExecutorService(dialogs as unknown as DialogService, fakeRegistry(s3Service), spyObj<AnalyticsService>('AnalyticsService', ['trackCreateFolder']), bucketSearch as unknown as BucketSearchService, overlay, deletions, CreateFolderComponent);
    });

    it('creates nothing inside a folder whose delete is running, and says why', async () => {
        const sd = { connectionId: 'c1', rootId: 'b1' };
        const team = folder('team');
        deletions.start(storageRef(sd), team);

        const error = await firstValueFrom(service.createFolder(sd, 'team/sub/', 'photos')).catch(failure => failure);
        const sameName = await firstValueFrom(service.createFolder(sd, '', 'team')).catch(failure => failure);

        expect(error.message).toBe('team is being deleted. Try again once it has finished.');
        expect(sameName.message).toBe('team is being deleted. Try again once it has finished.');
        expect(s3Service.createFolder).not.toHaveBeenCalled();
        deletions.end(storageRef(sd), team);
    });

    it('opens a modal dialog and counts it as an open overlay until it closes', () => {
        const onClose = new Subject<void>();
        dialogs.open.mockReturnValue({ onClose } as unknown as DynamicDialogRef);

        service.openCreateFolderDialog({ storageDescriptor: { connectionId: 'c1', rootId: 'b1' }, key: 'a/' });

        const config = vi.mocked(dialogs.open).mock.lastCall[1];
        expect(config).toEqual(expect.objectContaining({ header: 'Create folder', modal: true }));
        expect(config.draggable).toBeFalsy();
        expect(overlay.count).toBe(1);
        onClose.next();
        expect(overlay.count).toBe(0);
    });

    it('stamps the storage the folder was created in', () => {
        const seen: any[] = [];
        service.result$.subscribe(r => seen.push(r));

        service.createFolder({ connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' }, 'team/', 'photos').subscribe();

        expect(seen.length).toBe(1);
        expect(seen[0].storage).toEqual({ connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' });
        expect(seen[0].key).toBe('team/photos/');
    });

    it('hands the connector the parent and the name apart', () => {
        const sd = { connectionId: 'c1', rootId: 'b1' };

        service.createFolder(sd, 'team/', 'photos').subscribe();

        expect(s3Service.createFolder).toHaveBeenCalledWith(sd, 'team/', 'photos');
    });

    it('invalidates the search cache for the bucket written to', () => {
        service.createFolder({ connectionId: 'c1', rootId: 'b1' }, '', 'photos').subscribe();

        expect(bucketSearch.invalidate).toHaveBeenCalledWith('c1', 'b1');
    });

    it('publishes the folder the new entry landed in', () => {
        const changes: ExplorerChange[] = [];
        service.changes$.subscribe(c => changes.push(c));

        service.createFolder({ connectionId: 'c1', rootId: 'b1' }, 'team/', 'photos').subscribe();

        expect(changes).toEqual([expect.objectContaining({ parentId: 'team/', entryIsFolder: true })]);
    });

    it('publishes nothing when the create fails', () => {
        s3Service.createFolder.mockReturnValue(throwError(() => new Error('Access Denied')));
        const seen: unknown[] = [];
        service.result$.subscribe(r => seen.push(r));

        service.createFolder({ connectionId: 'c1', rootId: 'b1' }, '', 'photos').subscribe({ error: () => { } });

        expect(seen).toEqual([]);
    });

    it('lists the parent for the clash check, and reads a failed listing as empty', async () => {
        s3Service.listItems.mockReturnValue(of({ rows: [folder('reports')] }));
        expect(await firstValueFrom(service.siblings({ connectionId: 'c1', rootId: 'b1' }, '')))
            .toEqual([folder('reports')]);

        s3Service.listItems.mockReturnValue(throwError(() => new Error('denied')));
        expect(await firstValueFrom(service.siblings({ connectionId: 'c1', rootId: 'b1' }, ''))).toEqual([]);
    });

    it('names the parent as a path from the scope root', async () => {
        expect(await firstValueFrom(service.location({ connectionId: 'c1', rootId: 'b1' }, 'reports/2026/')))
            .toBe('b1/reports/2026/');
        expect(await firstValueFrom(service.location({ connectionId: 'c1', rootId: 'b1' }, ''))).toBe('b1/');
    });

    it('names no parent when the connector cannot walk to it', async () => {
        s3Service.ancestors.mockReturnValue(throwError(() => new Error('unsupported')));

        expect(await firstValueFrom(service.location({ connectionId: 'c1', rootId: 'b1' }, 'x/'))).toBe('');
    });
});
