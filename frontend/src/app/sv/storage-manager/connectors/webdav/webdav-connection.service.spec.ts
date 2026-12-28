import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { WebDavConnectionService } from './webdav-connection.service';
import { WebDavSecretStore } from './webdav-secret.store';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { WebDavConnection } from '../../service/dto/connection';
import { spyObj } from '../../../../../testing/spy-obj';

describe('WebDavConnectionService', () => {
    let credentials: MockedObject<CredentialsStorageService>;
    let secrets: MockedObject<WebDavSecretStore>;
    let service: WebDavConnectionService;

    beforeEach(() => {
        credentials = spyObj<CredentialsStorageService>('CredentialsStorageService', ['put', 'remove']);
        credentials.put.mockResolvedValue();
        credentials.remove.mockResolvedValue();
        secrets = spyObj<WebDavSecretStore>('WebDavSecretStore', ['put', 'remove']);
        secrets.put.mockResolvedValue();
        TestBed.configureTestingModule({
            providers: [
                WebDavConnectionService,
                { provide: CredentialsStorageService, useValue: credentials },
                { provide: WebDavSecretStore, useValue: secrets },
            ],
        });
        service = TestBed.inject(WebDavConnectionService);
    });

    const record = () => vi.mocked(credentials.put).mock.lastCall[1] as WebDavConnection;

    it('writes a webdav record that carries no password', async () => {
        const id = await firstValueFrom(service.create('Home NAS', 'https://dav.example.com/share/', 'alice', 'generic', 'app-password'));

        expect(record().connector).toBe('webdav');
        expect(record().connectionId).toBe(id);
        expect(record().username).toBe('alice');
        expect(record().provider).toBe('generic');
        expect(record().type).toBe(ConnectionTypeEnum.local);
        expect(JSON.stringify(record())).not.toContain('app-password');
    });

    it('normalises the base URL so joined paths never double the slash', async () => {
        await firstValueFrom(service.create('Home', ' https://dav.example.com/share/ ', 'alice', 'generic', 'p'));

        expect(record().baseUrl).toBe('https://dav.example.com/share');
    });

    it('stores the password under the new connection id', async () => {
        const id = await firstValueFrom(service.create('Home', 'https://dav.example.com', 'alice', 'generic', 'app-password'));

        expect(secrets.put).toHaveBeenCalledWith(id, { password: 'app-password' });
    });

    // A record with no secret reports itself broken and can be deleted from the UI. A
    // secret under an id no record names is unreachable and survives every deletion.
    it('removes the half-written record when the password cannot be stored', async () => {
        secrets.put.mockRejectedValue(new Error('storage full'));

        await expect(firstValueFrom(service.create('Home', 'https://dav.example.com', 'alice', 'generic', 'p'))).rejects.toThrow();
        expect(credentials.remove).toHaveBeenCalled();
    });
});

/**
 * Until 3a a WebDAV connection could not be edited at all: the dialog was create-only
 * and minted a fresh UUID every save, so a typo'd address or a rotated app password
 * could only be repaired by deleting the connection and retyping everything.
 */
describe('WebDavConnectionService.update', () => {
    let credentials: MockedObject<CredentialsStorageService>;
    let secrets: MockedObject<WebDavSecretStore>;
    let service: WebDavConnectionService;

    const existing: WebDavConnection = {
        connectionId: 'c1', connectionName: 'Cloud', connector: 'webdav',
        baseUrl: 'https://cloud.example.com', username: 'alice', provider: 'nextcloud',
        type: ConnectionTypeEnum.local,
    };

    beforeEach(() => {
        credentials = spyObj<CredentialsStorageService>('CredentialsStorageService', ['put', 'remove']);
        credentials.put.mockResolvedValue();
        credentials.remove.mockResolvedValue();
        // `get` too: rewrite() reads the existing secret so it can put it back if the
        // record write then fails.
        secrets = spyObj<WebDavSecretStore>('WebDavSecretStore', ['put', 'get', 'remove']);
        secrets.put.mockResolvedValue();
        secrets.remove.mockResolvedValue();
        secrets.get.mockResolvedValue({ password: 'old-app-password' });
        TestBed.configureTestingModule({
            providers: [
                WebDavConnectionService,
                { provide: CredentialsStorageService, useValue: credentials },
                { provide: WebDavSecretStore, useValue: secrets },
            ],
        });
        service = TestBed.inject(WebDavConnectionService);
    });

    const record = () => vi.mocked(credentials.put).mock.lastCall[1] as WebDavConnection;

    /**
     * The whole point of an edit: the id is what the saved workspace, the stored secret
     * and every open pane refer to. A new one would leave all three pointing at a
     * connection that no longer exists — which is what delete-and-recreate did.
     */
    it('keeps the connection id', async () => {
        await firstValueFrom(service.update(existing, {
            connectionName: 'Cloud', baseUrl: 'https://cloud.example.com',
            username: 'alice', provider: 'nextcloud',
        }));

        expect(record().connectionId).toBe('c1');
    });

    it('writes the edited fields', async () => {
        await firstValueFrom(service.update(existing, {
            connectionName: 'Work cloud', baseUrl: 'https://new.example.com/dav/',
            username: 'alice.smith', provider: 'owncloud',
        }));

        expect(record().connectionName).toBe('Work cloud');
        expect(record().baseUrl).toBe('https://new.example.com/dav');
        expect(record().username).toBe('alice.smith');
        expect(record().provider).toBe('owncloud');
    });

    /**
     * Blank means unchanged, not empty. The dialog cannot show a stored password back to
     * the user, so an edit that only fixes a typo'd address leaves the box empty — and
     * writing that through would replace a working credential with nothing.
     */
    it('leaves the stored password alone when none was entered', async () => {
        await firstValueFrom(service.update(existing, {
            connectionName: 'Cloud', baseUrl: 'https://cloud.example.com',
            username: 'alice', provider: 'nextcloud',
        }));

        expect(secrets.put).not.toHaveBeenCalled();
    });

    it('replaces the stored password when one was entered', async () => {
        await firstValueFrom(service.update(existing, {
            connectionName: 'Cloud', baseUrl: 'https://cloud.example.com',
            username: 'alice', provider: 'nextcloud', password: 'new-app-password',
        }));

        expect(secrets.put).toHaveBeenCalledWith('c1', { password: 'new-app-password' });
        // And nothing rolled it back, because the record write succeeded.
        expect(secrets.put).toHaveBeenCalledTimes(1);
    });

    /**
     * Unlike create, a failed secret write must NOT remove the record: the connection
     * already existed and the user was only editing it. Deleting it would turn a failed
     * password change into a lost connection.
     */
    it('keeps the existing record when the new password cannot be stored', async () => {
        secrets.put.mockRejectedValue(new Error('storage full'));

        await expect(firstValueFrom(service.update(existing, {
            connectionName: 'Cloud', baseUrl: 'https://cloud.example.com',
            username: 'alice', provider: 'nextcloud', password: 'new-app-password',
        }))).rejects.toThrow();

        expect(credentials.remove).not.toHaveBeenCalled();
    });
});

/**
 * The mirror-image partial failure, found in review.
 *
 * rewrite() writes the secret first so a rejected PASSWORD write leaves the connection
 * untouched. That leaves the other order to handle: the secret lands, the record does
 * not, and the NEW server's password now sits against the OLD address — so the next
 * browse sends it there. A failed save has to be a failed save, not a quietly
 * mismatched pair.
 */
describe('WebDavConnectionService.update partial failure', () => {
    let credentials: MockedObject<CredentialsStorageService>;
    let secrets: MockedObject<WebDavSecretStore>;
    let service: WebDavConnectionService;

    const existing: WebDavConnection = {
        connectionId: 'c1', connectionName: 'Cloud', connector: 'webdav',
        baseUrl: 'https://cloud.example.com', username: 'alice', provider: 'nextcloud',
        type: ConnectionTypeEnum.local,
    };
    const edits = {
        connectionName: 'Cloud', baseUrl: 'https://new.example.com',
        username: 'alice', provider: 'nextcloud' as const, password: 'new-server-password',
    };

    beforeEach(() => {
        TestBed.resetTestingModule();
        credentials = spyObj<CredentialsStorageService>('CredentialsStorageService', ['put', 'remove']);
        credentials.put.mockRejectedValue(new Error('quota'));
        credentials.remove.mockResolvedValue();
        secrets = spyObj<WebDavSecretStore>('WebDavSecretStore', ['put', 'get', 'remove']);
        secrets.put.mockResolvedValue();
        secrets.remove.mockResolvedValue();
        secrets.get.mockResolvedValue({ password: 'old-server-password' });
        TestBed.configureTestingModule({
            providers: [
                WebDavConnectionService,
                { provide: CredentialsStorageService, useValue: credentials },
                { provide: WebDavSecretStore, useValue: secrets },
            ],
        });
        service = TestBed.inject(WebDavConnectionService);
    });

    it('puts the old password back when the record cannot be written', async () => {
        await expect(firstValueFrom(service.update(existing, edits))).rejects.toThrow();

        expect(vi.mocked(secrets.put).mock.lastCall[1]).toEqual({ password: 'old-server-password' });
    });

    // Nothing to restore, so the new password must not be left behind either — it
    // belongs to a server this connection is not pointed at.
    it('clears the secret when there was none to restore', async () => {
        secrets.get.mockResolvedValue(null);

        await expect(firstValueFrom(service.update(existing, edits))).rejects.toThrow();

        expect(secrets.remove).toHaveBeenCalledWith('c1');
    });
});
