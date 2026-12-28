import type { MockedObject } from 'vitest';
import { of, throwError } from 'rxjs';
import { SendToDriveService } from './send-to-drive.service';
import { DriveAuthService } from '../../connectors/drive/drive-auth.service';
import { GrantCancelled } from '../../connectors/drive/drive-destination';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FileCopyMoveService } from '../file-copy-move/file-copy-move.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { spyObj } from '../../../../../testing/spy-obj';

const SCOPE: ConnectionScope = { connectionId: 'cid-1', rootId: 'bucket' };
const DOC = { id: 'folder1', name: 'doc' };

const file = (name: string): ExplorerItem => ({
    id: name, parentId: '', displayPath: name, name, isFolder: false, extension: 'txt',
} as ExplorerItem);

const folder = (name: string): ExplorerItem => ({
    id: `${name}/`, parentId: '', displayPath: `${name}/`, name, isFolder: true, extension: '',
} as ExplorerItem);

class FakeStorage {
    values = new Map<string, unknown>();
    async get<T>(key: string): Promise<T | undefined> { return this.values.get(key) as T; }
    async set(key: string, value: unknown): Promise<void> { this.values.set(key, value); }
}

describe('SendToDriveService', () => {
    let driveAuth: MockedObject<DriveAuthService>;
    let copyMove: MockedObject<FileCopyMoveService>;
    let messages: MockedObject<AppMessagesService>;
    let storage: FakeStorage;
    let svc: SendToDriveService;

    beforeEach(() => {
        driveAuth = spyObj<DriveAuthService>('DriveAuthService', ['requestDriveAccess', 'pickDestinations', 'describeDestination']);
        driveAuth.requestDriveAccess.mockReturnValue(Promise.resolve(true));
        driveAuth.pickDestinations.mockReturnValue(of([DOC]));
        driveAuth.describeDestination.mockReturnValue(of(DOC));
        copyMove = spyObj<FileCopyMoveService>('FileCopyMoveService', ['copyMove']);
        copyMove.copyMove.mockReturnValue(Promise.resolve(true));
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showInfo', 'showWarn', 'showError']);
        storage = new FakeStorage();
        svc = new SendToDriveService(driveAuth, storage as unknown as KeyValueStorage, copyMove, messages);
    });

    // Chrome grants an optional permission only inside the gesture that reached here,
    // so it cannot wait for the picker to come back.
    it('asks for the googleapis host before opening the picker', async () => {
        const order: string[] = [];
        driveAuth.requestDriveAccess.mockImplementation(() => {
            order.push('permission');
            return Promise.resolve(true);
        });
        driveAuth.pickDestinations.mockImplementation(() => {
            order.push('picker');
            return of([DOC]);
        });

        await svc.send(SCOPE, [file('a.txt')]);

        expect(order).toEqual(['permission', 'picker']);
    });

    it('does not open the picker when the host grant is refused', async () => {
        driveAuth.requestDriveAccess.mockReturnValue(Promise.resolve(false));

        await svc.send(SCOPE, [file('a.txt')]);

        expect(driveAuth.pickDestinations).not.toHaveBeenCalled();
        expect(copyMove.copyMove).not.toHaveBeenCalled();
    });

    it('sends every selected file to the picked folder', async () => {
        await svc.send(SCOPE, [file('a.txt'), file('b.txt')]);

        expect(copyMove.copyMove).toHaveBeenCalledTimes(2);
        const descriptor = vi.mocked(copyMove.copyMove).mock.calls[0][0];
        expect(descriptor.destinationStorageDescriptor.connector).toBe('drive');
        expect(descriptor.destinationStorageDescriptor.rootId).toBe('folder1');
    });

    // A Drive folder's id is an opaque token; the transfer panel's title names the
    // destination from the scope, and would otherwise show that token.
    it('names the destination folder by its Drive name, not its id', async () => {
        await svc.send(SCOPE, [file('a.txt')]);

        const descriptor = vi.mocked(copyMove.copyMove).mock.calls[0][0];
        expect(descriptor.destinationStorageDescriptor.rootName).toBe(DOC.name);
    });

    it('reuses a remembered folder without opening the picker', async () => {
        await svc.send(SCOPE, [file('a.txt')], DOC);

        expect(driveAuth.pickDestinations).not.toHaveBeenCalled();
        expect(copyMove.copyMove).toHaveBeenCalled();
    });

    // The user can withdraw a folder in Drive at any time; asking again beats failing.
    it('opens the picker when a remembered folder is no longer granted', async () => {
        driveAuth.describeDestination.mockReturnValue(throwError(() => ({ status: 404 })));

        await svc.send(SCOPE, [file('a.txt')], DOC);

        expect(driveAuth.pickDestinations).toHaveBeenCalled();
        expect(copyMove.copyMove).toHaveBeenCalled();
    });

    it('remembers what was picked, most recent first, without duplicates', async () => {
        await svc.send(SCOPE, [file('a.txt')]);
        driveAuth.pickDestinations.mockReturnValue(of([{ id: 'folder2', name: 'platforms' }]));
        await svc.send(SCOPE, [file('b.txt')]);
        driveAuth.pickDestinations.mockReturnValue(of([DOC]));
        await svc.send(SCOPE, [file('c.txt')]);

        expect(await svc.remembered()).toEqual([DOC, { id: 'folder2', name: 'platforms' }]);
    });

    it('stays quiet when the user closes the picker', async () => {
        driveAuth.pickDestinations.mockReturnValue(throwError(() => new GrantCancelled('closed')));

        await svc.send(SCOPE, [file('a.txt')]);

        expect(copyMove.copyMove).not.toHaveBeenCalled();
        expect(messages.showError).not.toHaveBeenCalled();
    });

    it('surfaces a real authorization failure', async () => {
        driveAuth.pickDestinations.mockReturnValue(throwError(() => new Error('admin_policy_enforced')));

        await svc.send(SCOPE, [file('a.txt')]);

        expect(messages.showError).toHaveBeenCalled();
    });

    // Drive has no paths, so a folder's contents would arrive flattened.
    it('skips folders and says how many', async () => {
        await svc.send(SCOPE, [file('a.txt'), folder('reports'), folder('logs')]);

        expect(copyMove.copyMove).toHaveBeenCalledTimes(1);
        expect(vi.mocked(messages.showInfo).mock.lastCall[0]).toContain('2 folders skipped');
    });

    // Prompting for a host permission before noticing there is nothing to send would ask
    // the user for access and then tell them it was pointless.
    it('refuses a selection with nothing but folders, without asking for anything', async () => {
        await svc.send(SCOPE, [folder('reports')]);

        expect(driveAuth.requestDriveAccess).not.toHaveBeenCalled();
        expect(driveAuth.pickDestinations).not.toHaveBeenCalled();
        expect(messages.showWarn).toHaveBeenCalled();
    });
});

describe('SendToDriveService — what the reviews caught', () => {
    let driveAuth: MockedObject<DriveAuthService>;
    let copyMove: MockedObject<FileCopyMoveService>;
    let messages: MockedObject<AppMessagesService>;
    let storage: FakeStorage;
    let svc: SendToDriveService;

    const PLATFORMS = { id: 'folder2', name: 'platforms' };

    beforeEach(() => {
        driveAuth = spyObj<DriveAuthService>('DriveAuthService', ['requestDriveAccess', 'pickDestinations', 'describeDestination']);
        driveAuth.requestDriveAccess.mockReturnValue(Promise.resolve(true));
        driveAuth.pickDestinations.mockReturnValue(of([DOC]));
        driveAuth.describeDestination.mockReturnValue(of(DOC));
        copyMove = spyObj<FileCopyMoveService>('FileCopyMoveService', ['copyMove']);
        copyMove.copyMove.mockReturnValue(Promise.resolve(true));
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showInfo', 'showWarn', 'showError']);
        storage = new FakeStorage();
        svc = new SendToDriveService(driveAuth, storage as unknown as KeyValueStorage, copyMove, messages);
    });

    // Google grants every folder in one pick. Keeping only the first made the user
    // consent again for access they had already given.
    it('remembers every folder a single pick granted, target first', async () => {
        driveAuth.pickDestinations.mockReturnValue(of([DOC, PLATFORMS]));

        await svc.send(SCOPE, [file('a.txt')]);

        expect(await svc.remembered()).toEqual([DOC, PLATFORMS]);
        expect(vi.mocked(copyMove.copyMove).mock.calls[0][0].destinationStorageDescriptor.rootId)
            .toBe(DOC.id);
    });

    // A folder renamed in Drive would otherwise keep its old name in the menu forever.
    it('adopts the name Drive reports when reusing a remembered folder', async () => {
        driveAuth.describeDestination.mockReturnValue(of({ id: 'folder1', name: 'documentation' }));

        await svc.send(SCOPE, [file('a.txt')], DOC);

        expect(await svc.remembered()).toEqual([{ id: 'folder1', name: 'documentation' }]);
        expect(vi.mocked(messages.showInfo).mock.lastCall[0]).toContain('documentation');
    });

    // Treating a 5xx or an offline browser as "revoked" would reopen consent for nothing.
    it('surfaces a server error instead of reopening the picker', async () => {
        driveAuth.describeDestination.mockReturnValue(throwError(() => ({ status: 503 })));

        await svc.send(SCOPE, [file('a.txt')], DOC);

        expect(driveAuth.pickDestinations).not.toHaveBeenCalled();
        expect(messages.showError).toHaveBeenCalled();
        expect(copyMove.copyMove).not.toHaveBeenCalled();
    });
});
