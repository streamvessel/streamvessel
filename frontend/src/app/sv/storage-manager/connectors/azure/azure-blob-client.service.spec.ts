import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { AzureBlobClientService, AzureCredentials } from './azure-blob-client.service';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { HostAccessService } from '../../service/host-access.service';
import { AzureSecretStore } from './azure-secret.store';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { isUserFacing } from '../../../../service/user-facing-error';
import { spyObj } from '../../../../../testing/spy-obj';

const SAS: AzureCredentials = {
    accountName: 'acct', endpoint: 'https://acct.blob.core.windows.net', auth: 'sas', secret: 'sv=1&sp=rl&sig=abc%3D',
};
const KEY: AzureCredentials = {
    accountName: 'devstoreaccount1', endpoint: 'http://127.0.0.1:10000/devstoreaccount1', auth: 'key',
    // Security: Azurite's published development key, the same in every install.
    // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret
    secret: 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==',
};

describe('AzureBlobClientService', () => {
    let hostAccess: MockedObject<HostAccessService>;
    let client: AzureBlobClientService;
    let fetchSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        hostAccess = spyObj<HostAccessService>('HostAccessService', ['originsGranted']);
        hostAccess.originsGranted.mockResolvedValue(true);
        TestBed.configureTestingModule({
            providers: [
                AzureBlobClientService,
                { provide: HostAccessService, useValue: hostAccess },
                { provide: CredentialsStorageService, useValue: spyObj<CredentialsStorageService>('Credentials', ['get']) },
                { provide: AzureSecretStore, useValue: spyObj<AzureSecretStore>('Secrets', ['get']) },
            ],
        });
        client = TestBed.inject(AzureBlobClientService);
        fetchSpy = vi.spyOn(window, 'fetch').mockResolvedValue(new Response('', { status: 200 }));
    });

    const sent = () => fetchSpy.mock.calls[0] as [string, RequestInit];

    it('puts the SAS token after its own parameters, each encoded, and sends no Authorization', async () => {
        await client.sendWith(SAS, {
            method: 'GET', container: 'logs', query: { restype: 'container', comp: 'list', prefix: 'a b/', marker: undefined },
        });
        const [url, init] = sent();
        expect(url).toBe('https://acct.blob.core.windows.net/logs?restype=container&comp=list&prefix=a%20b%2F&sv=1&sp=rl&sig=abc%3D');
        const headers = init.headers as Record<string, string>;
        expect(headers['authorization']).toBeUndefined();
        expect(headers['x-ms-version']).toBe('2021-12-02');
        expect(init.credentials).toBe('omit');
        expect(init.redirect).toBe('error');
        // The browser's own revalidation adds headers SharedKey signs.
        expect(init.cache).toBe('no-store');
    });

    it('signs with SharedKey and names the content type itself, so the signed one is the one sent', async () => {
        await client.sendWith(KEY, { method: 'PUT', container: 'logs', blob: 'a.txt', body: new Blob(['hi'], { type: 'image/png' }) });
        const headers = sent()[1].headers as Record<string, string>;
        expect(headers['authorization']).toMatch(/^SharedKey devstoreaccount1:[A-Za-z0-9+/]+=*$/);
        expect(headers['content-type']).toBe('application/octet-stream');
        expect(sent()[0]).toBe('http://127.0.0.1:10000/devstoreaccount1/logs/a.txt');
    });

    it('refuses before any request when the host is not granted', async () => {
        hostAccess.originsGranted.mockResolvedValue(false);
        await expect(client.sendWith(SAS, { method: 'GET' })).rejects.toBeInstanceOf(HostGrantDeniedError);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('refuses plain http to a public host before any request', async () => {
        await expect(client.sendWith({ ...SAS, endpoint: 'http://acct.blob.core.windows.net' }, { method: 'GET' }))
            .rejects.toThrowError(/plain http/);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('decodes Azure\'s error and words an authentication failure for the reader', async () => {
        fetchSpy.mockResolvedValue(new Response(
            '<?xml version="1.0"?><Error><Code>AuthenticationFailed</Code><Message>Server failed</Message></Error>',
            { status: 403 }));
        const error = await client.sendWith(SAS, { method: 'GET' }).catch(e => e);
        expect(error.status).toBe(403);
        expect(error.code).toBe('AuthenticationFailed');
        expect(isUserFacing(error)).toBe(true);
        expect(error.message).toMatch(/expired/);
    });

    it('reads a HEAD\'s error code from its header, since it has no body', async () => {
        fetchSpy.mockResolvedValue(new Response(null, { status: 404, headers: { 'x-ms-error-code': 'BlobNotFound' } }));
        const error = await client.sendWith(SAS, { method: 'HEAD', container: 'c', blob: 'b' }).catch(e => e);
        expect(error.status).toBe(404);
        expect(error.code).toBe('BlobNotFound');
    });

    it('says the account could not be reached when fetch rejects', async () => {
        fetchSpy.mockRejectedValue(new TypeError('Failed to fetch'));
        const error = await client.sendWith(SAS, { method: 'GET' }).catch(e => e);
        expect(isUserFacing(error)).toBe(true);
        expect(error.message).toMatch(/Could not reach acct\.blob\.core\.windows\.net/);
    });

    it('hands out a blob URL encoded per segment and carrying the SAS, for Copy Blob\'s source', () => {
        expect(client.blobUrl(SAS, 'logs', 'y=2026/a #b.json'))
            .toBe('https://acct.blob.core.windows.net/logs/y%3D2026/a%20%23b.json?sv=1&sp=rl&sig=abc%3D');
        expect(client.blobUrl(KEY, 'logs', 'a.json', '2026-12-01T10:00:00.0000000Z'))
            .toBe('http://127.0.0.1:10000/devstoreaccount1/logs/a.json?versionid=2026-12-01T10%3A00%3A00.0000000Z');
        expect(client.blobUrl(KEY, 'logs', 'a.json')).toBe('http://127.0.0.1:10000/devstoreaccount1/logs/a.json');
    });

    it('refuses a name a URL would turn into another blob\'s', () => {
        for (const name of ['dst/data/../report.csv', './a', 'a/..']) {
            expect(() => client.blobUrl(KEY, 'logs', name)).toThrow('named “.” or “..”');
        }
        expect(client.blobUrl(KEY, 'logs', 'a/..b/.c')).toContain('/a/..b/.c');
    });

    describe('a link to one blob', () => {
        const saved = (credentials: AzureCredentials) => {
            const { accountName, endpoint, auth, secret } = credentials;
            (TestBed.inject(CredentialsStorageService) as MockedObject<CredentialsStorageService>).get
                .mockResolvedValue({ connector: 'azure', accountName, endpoint, auth } as any);
            (TestBed.inject(AzureSecretStore) as MockedObject<AzureSecretStore>).get
                .mockResolvedValue({ kind: auth!, value: secret });
        };

        it('is read-only, signed with the account key, and ends within seven days', async () => {
            saved(KEY);
            const link = new URL(await client.shareUrl('c', 'logs', 'a b.txt', 30 * 24 * 60 * 60));
            expect(link.pathname).toBe('/devstoreaccount1/logs/a%20b.txt');
            expect(link.searchParams.get('sp')).toBe('r');
            expect(link.searchParams.get('sr')).toBe('b');
            const days = (Date.parse(link.searchParams.get('se')!) - Date.now()) / (24 * 60 * 60 * 1000);
            expect(days).toBeGreaterThan(6.99);
            expect(days).toBeLessThanOrEqual(7);
            expect(fetchSpy).not.toHaveBeenCalled();
        });

        it('is never made from a SAS token, which it would have to carry', async () => {
            saved(SAS);
            const refused = await client.shareUrl('c', 'logs', 'a.txt', 60).catch(e => e);
            expect(isUserFacing(refused)).toBe(true);
            expect(refused.message).not.toContain('sig=');
        });

        it('is refused for a name the address would resolve elsewhere', async () => {
            saved(KEY);
            await expect(client.shareUrl('c', 'logs', 'a/../b.txt', 60)).rejects.toThrowError(/cannot be reached/);
        });
    });
});
