import type { MockedObject } from 'vitest';
import { Observable, of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { ImportFromDriveService } from './import-from-drive.service';
import { DriveAuthService } from '../../connectors/drive/drive-auth.service';
import { GrantCancelled } from '../../connectors/drive/drive-destination';
import { FileCopyMoveService } from '../file-copy-move/file-copy-move.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { ConnectionScope } from '../../common/connection-scope';
import { spyObj } from '../../../../../testing/spy-obj';

const SCOPE: ConnectionScope = { connectionId: 'cid-1', rootId: 'bucket' };

const driveFile = (id: string, name: string, mimeType = 'text/plain') => ({ id, name, mimeType, size: 10 });

describe('ImportFromDriveService', () => {
    let driveAuth: MockedObject<DriveAuthService>;
    let copyMove: MockedObject<FileCopyMoveService>;
    let messages: MockedObject<AppMessagesService>;
    let connector: MockedObject<Connector>;
    let svc: ImportFromDriveService;

    beforeEach(() => {
        driveAuth = spyObj<DriveAuthService>('DriveAuthService', ['requestDriveAccess', 'pickFiles', 'describeFile']);
        driveAuth.requestDriveAccess.mockReturnValue(Promise.resolve(true));
        driveAuth.pickFiles.mockReturnValue(of(['f1']));
        driveAuth.describeFile.mockReturnValue(of(driveFile('f1', 'notes.txt')));
        copyMove = spyObj<FileCopyMoveService>('FileCopyMoveService', ['copyMoveChecked']);
        copyMove.copyMoveChecked.mockImplementation(async (descriptors) => descriptors.map(() => true));
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showInfo', 'showWarn', 'showError']);
        connector = spyObj<Connector>('Connector', ['releaseBatch']);
        const registry = { for: () => connector } as unknown as ConnectorRegistry;
        svc = new ImportFromDriveService(driveAuth, copyMove, registry, messages);
    });

    it('copies each picked file into the folder it was asked for', async () => {
        driveAuth.pickFiles.mockReturnValue(of(['f1', 'f2']));
        driveAuth.describeFile.mockImplementation((id: string) => of(driveFile(id, `${id}.txt`)));

        await svc.import(SCOPE, 'reports/');

        // One batch, so a name the folder already holds is asked about once for the whole pick.
        expect(copyMove.copyMoveChecked).toHaveBeenCalledTimes(1);
        const [first, second] = vi.mocked(copyMove.copyMoveChecked).mock.calls[0][0];
        expect(second.copyMoveItemsHandle.sourceItem.id).toBe('f2');
        expect(first.destinationPrefix).toBe('reports/');
        expect(first.destinationStorageDescriptor).toBe(SCOPE);
        expect(first.sourceStorageDescriptor.connector).toBe('drive');
        expect(first.copyMoveItemsHandle.sourceItem.id).toBe('f1');
        expect(first.copyMoveItemsHandle.sourceItem.name).toBe('f1.txt');
    });

    it('gives the whole import one batch id and releases it once', async () => {
        driveAuth.pickFiles.mockReturnValue(of(['f1', 'f2']));
        driveAuth.describeFile.mockImplementation((id: string) => of(driveFile(id, `${id}.txt`)));

        await svc.import(SCOPE, '');

        const ids = vi.mocked(copyMove.copyMoveChecked).mock.calls[0][0].map(d => d.batchId);
        expect(new Set(ids).size).toBe(1);
        expect(connector.releaseBatch).toHaveBeenCalledTimes(1);
        expect(connector.releaseBatch).toHaveBeenCalledWith(ids[0]);
    });

    it('refuses a Google Doc and imports the rest', async () => {
        driveAuth.pickFiles.mockReturnValue(of(['f1', 'f2']));
        driveAuth.describeFile.mockImplementation((id: string) => of(id === 'f1'
            ? driveFile('f1', 'Notes', 'application/vnd.google-apps.document')
            : driveFile('f2', 'ok.txt')));

        await svc.import(SCOPE, '');

        const descriptors = vi.mocked(copyMove.copyMoveChecked).mock.calls[0][0];
        expect(descriptors.length).toBe(1);
        expect(descriptors[0].copyMoveItemsHandle.sourceItem.id).toBe('f2');
        // Singular, because one skipped file is the common case.
        expect(messages.showInfo)
            .toHaveBeenCalledWith(expect.stringMatching(/1 Google Doc skipped/));
    });

    it('imports the rest when one file cannot be read', async () => {
        driveAuth.pickFiles.mockReturnValue(of(['f1', 'f2']));
        driveAuth.describeFile.mockImplementation((id: string) => id === 'f1'
            ? throwError(() => new HttpErrorResponse({ status: 404 }))
            : of(driveFile('f2', 'ok.txt')));

        await svc.import(SCOPE, '');

        expect(vi.mocked(copyMove.copyMoveChecked).mock.calls[0][0].length).toBe(1);
        expect(messages.showInfo).toHaveBeenCalledWith(expect.stringMatching(/1 unavailable/));
    });

    it('imports nothing and says so when every file is refused', async () => {
        driveAuth.describeFile.mockReturnValue(of(driveFile('f1', 'Notes', 'application/vnd.google-apps.document')));

        await svc.import(SCOPE, '');

        expect(copyMove.copyMoveChecked).not.toHaveBeenCalled();
        // Naming the way out matters more than naming the limit: without it the user
        // is told no and left to guess that Drive can convert the document for them.
        expect(messages.showWarn)
            .toHaveBeenCalledWith(expect.stringMatching(/File → Download/));
    });

    // S3 reads a slash as a path separator, so a Drive name carrying one would nest the
    // object a level below the folder on screen.
    it('replaces a slash in a Drive name', async () => {
        driveAuth.describeFile.mockReturnValue(of(driveFile('f1', 'Q3/Q4 report.pdf')));

        await svc.import(SCOPE, '');

        expect(vi.mocked(copyMove.copyMoveChecked).mock.calls[0][0][0].copyMoveItemsHandle.sourceItem.name)
            .toBe('Q3_Q4 report.pdf');
    });

    // Ugly, but a name that sanitises to nothing would write to the folder itself, and
    // createDestinationKey would refuse the whole row.
    it('falls back to the file id when a name sanitises to nothing', async () => {
        driveAuth.describeFile.mockReturnValue(of(driveFile('f1', '  ')));

        await svc.import(SCOPE, '');

        expect(vi.mocked(copyMove.copyMoveChecked).mock.calls[0][0][0].copyMoveItemsHandle.sourceItem.name)
            .toBe('f1');
    });

    it('says nothing when the user closes the picker', async () => {
        driveAuth.pickFiles.mockReturnValue(throwError(() => new GrantCancelled('closed')));

        await svc.import(SCOPE, '');

        expect(copyMove.copyMoveChecked).not.toHaveBeenCalled();
        expect(messages.showError).not.toHaveBeenCalled();
    });

    // Two clicks would open two consent windows and run two imports.
    it('ignores a second call while one is still running', async () => {
        let release: (ids: string[]) => void;
        driveAuth.pickFiles.mockReturnValue(new Observable<string[]>(sub => {
            release = ids => { sub.next(ids); sub.complete(); };
        }));

        const first = svc.import(SCOPE, '');
        await svc.import(SCOPE, '');
        expect(driveAuth.pickFiles).toHaveBeenCalledTimes(1);

        release(['f1']);
        await first;

        expect(vi.mocked(copyMove.copyMoveChecked).mock.calls[0][0].length).toBe(1);
    });

    it('stops when the host permission is declined', async () => {
        driveAuth.requestDriveAccess.mockReturnValue(Promise.resolve(false));

        await svc.import(SCOPE, '');

        expect(driveAuth.pickFiles).not.toHaveBeenCalled();
        expect(messages.showWarn).toHaveBeenCalled();
    });
});
