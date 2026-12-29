import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DialogService } from 'primeng/dynamicdialog';
import { ShareDialogService } from './share-dialog.service';
import { aiOffered } from './share-options';
import { ActionOverlayService } from '../file-actions/action-overlay.service';
import { AppMessagesService } from '../../../service/app-messages.service';
import { FolderDeletions } from '../file-actions/delete-object/folder-deletions.service';
import { ConnectionScope, storageRef } from '../common/connection-scope';
import { ExplorerItem } from '../common/explorer-item';
import { spyObj } from '../../../../testing/spy-obj';

describe('ShareDialogService', () => {
    const scope: ConnectionScope = { connectionId: 'c1', rootId: 'b' };
    const team = { id: 'team/', parentId: '', name: 'team', isFolder: true } as ExplorerItem;
    let dialogs: MockedObject<DialogService>;
    let messages: MockedObject<AppMessagesService>;
    let deletions: FolderDeletions;
    let service: ShareDialogService;

    beforeEach(() => {
        dialogs = spyObj<DialogService>('DialogService', ['open']);
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showInfo']);
        TestBed.configureTestingModule({
            providers: [
                ShareDialogService,
                { provide: DialogService, useValue: dialogs },
                { provide: ActionOverlayService, useValue: new ActionOverlayService() },
                { provide: AppMessagesService, useValue: messages },
            ],
        });
        service = TestBed.inject(ShareDialogService);
        deletions = TestBed.inject(FolderDeletions);
    });

    afterEach(() => deletions.end(storageRef(scope), team));

    it('shares nothing inside a folder whose delete is running, and says why', () => {
        deletions.start(storageRef(scope), team);

        service.open(scope, [{ ...team, id: 'team/a.txt', name: 'a.txt', isFolder: false }]);

        expect(messages.showInfo).toHaveBeenCalledTimes(1);

        expect(messages.showInfo).toHaveBeenCalledWith('team is being deleted. Try again once it has finished.');
        expect(dialogs.open).not.toHaveBeenCalled();
    });

    it('opens the dialog once that delete has ended', () => {
        deletions.start(storageRef(scope), team);
        deletions.end(storageRef(scope), team);

        service.open(scope, [team]);

        expect(dialogs.open).toHaveBeenCalled();
        expect(messages.showInfo).not.toHaveBeenCalled();
    });

    it('opens a connection you own as yours to share, titled for it, and one shared with you on AI apps alone', () => {
        dialogs.open.mockReturnValue(null as never);
        service.openForConnection({ connectionId: 'c1', connectionName: 'Main', owned: true });
        expect(dialogs.open.mock.lastCall![1]).toEqual(expect.objectContaining({
            header: 'Share “Main”',
            data: expect.objectContaining({
                storageDescriptor: { connectionId: 'c1', rootId: '', accountConnection: true, canManageAccess: true },
                items: [],
            }),
        }));
        expect((dialogs.open.mock.lastCall![1].data as { method?: string }).method).toBeUndefined();

        service.openForConnection({ connectionId: 'c2', connectionName: 'Theirs', owned: false, bucketPath: 'brand/press' });
        expect(dialogs.open.mock.lastCall![1]).toEqual(expect.objectContaining({
            header: 'Use “Theirs” with AI apps',
            data: expect.objectContaining({
                storageDescriptor: { connectionId: 'c2', rootId: 'brand', accountConnection: true, canManageAccess: false },
                method: 'ai',
            }),
        }));

        service.openForConnection({ connectionId: 'c3', connectionName: 'Blobs', owned: true, connector: 'azure' });
        expect((dialogs.open.mock.lastCall![1].data as { storageDescriptor: object }).storageDescriptor)
            .toEqual(expect.objectContaining({ connectionId: 'c3', connector: 'azure' }));
    });

    it('says a connection is Azure\'s, and offers AI apps on it', () => {
        dialogs.open.mockReturnValue(null as never);
        service.openForConnection({ connectionId: 'z1', connectionName: 'Blobs', connector: 'azure', owned: true });
        const { storageDescriptor } = dialogs.open.mock.lastCall![1].data as { storageDescriptor: ConnectionScope };
        expect(storageDescriptor.connector).toBe('azure');
        expect(aiOffered(true, { share: 'presigned' }, storageDescriptor)).toBe(true);
    });
});
