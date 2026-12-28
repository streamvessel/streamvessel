import type { MockedObject } from 'vitest';
import { HostGrantPrompter } from './host-grant-prompter';
import { firstValueFrom, of, throwError } from 'rxjs';
import { HostAccessService } from './host-access.service';
import { HostPermissions } from '../../../service/runtime/host-permissions';
import { environment } from '../../../../environments/environment';
import { ConnectionTypeEnum, S3Connection } from './dto/S3Connection';
import { S3LocalConnectionService } from '../connectors/s3/extension/s3-local-connection.service';
import { PackagedOriginAccessService } from '../../../service/packaged-origin-access.service';
import { HostGrantDeniedError } from '../../../service/client-token';
import { spyObj } from '../../../../testing/spy-obj';

function conn(partial: Partial<S3Connection> = {}): S3Connection {
    return { connectionName: 'c', accessKey: 'a', secretKey: 's', serviceEndpoint: 'https://s3.wasabisys.com', ...partial };
}

describe('HostAccessService', () => {
    let service: HostAccessService;
    let perms: MockedObject<HostPermissions>;
    let prompter: MockedObject<HostGrantPrompter>;
    let connections: MockedObject<S3LocalConnectionService>;
    const originalTarget = environment.target;

    beforeEach(() => {
        perms = spyObj<HostPermissions>('HostPermissions', ['contains', 'request']);
        prompter = spyObj<HostGrantPrompter>('HostGrantPrompter', ['prompt']);
        connections = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['getConnection']);
        connections.getConnection.mockReturnValue(of(conn()));
        service = new HostAccessService(perms, new PackagedOriginAccessService(perms, prompter), connections);
        (environment as any).target = 'extension';
    });

    afterEach(() => {
        (environment as any).target = originalTarget;
    });

    it('short-circuits to true on web without touching the adapter', async () => {
        (environment as any).target = 'web';
        expect(await service.ensureFor(conn())).toBe(true);
        expect(perms.contains).not.toHaveBeenCalled();
    });

    it('returns true without a dialog when access is already granted', async () => {
        perms.contains.mockResolvedValue(true);
        expect(await service.ensureFor(conn())).toBe(true);
        expect(prompter.prompt).not.toHaveBeenCalled();
    });

    it('opens the priming dialog and propagates its grant result', async () => {
        perms.contains.mockResolvedValue(false);
        prompter.prompt.mockResolvedValue(true);
        const granted = await service.ensureFor(conn());
        // Literals, not calls to endpointHostLabel/connectionToOrigins: the point
        // is to pin the values the dialog is opened with. Passing the raw endpoint
        // instead of its host label type-checks and only shows up as wrong copy.
        expect(prompter.prompt).toHaveBeenCalledWith('s3.wasabisys.com', ['https://s3.wasabisys.com/*', 'https://*.s3.wasabisys.com/*'], undefined);
        expect(granted).toBe(true);
    });

    it('propagates a denied dialog result as false', async () => {
        perms.contains.mockResolvedValue(false);
        prompter.prompt.mockResolvedValue(false);
        expect(await service.ensureFor(conn())).toBe(false);
    });

    describe('for an account connection', () => {
        const originalBackEndUrl = environment.backEndUrl;
        const originalBackEndPort = environment.backEndPort;
        const account = () => conn({ type: ConnectionTypeEnum.cloud });

        beforeEach(() => {
            environment.backEndUrl = 'https://app.streamvessel.com';
            environment.backEndPort = '';
        });
        afterEach(() => {
            environment.backEndUrl = originalBackEndUrl;
            environment.backEndPort = originalBackEndPort;
        });

        it('checks the backend origin, not the provider host', async () => {
            perms.contains.mockResolvedValue(true);

            expect(await service.isGranted(account())).toBe(true);

            expect(perms.contains).toHaveBeenCalledWith(['https://app.streamvessel.com/*']);
        });

        it('prompts for the backend host with a reason that names the account', async () => {
            perms.contains.mockResolvedValue(false);
            prompter.prompt.mockResolvedValue(true);

            expect(await service.ensureFor(account())).toBe(true);

            expect(prompter.prompt).toHaveBeenCalledWith('app.streamvessel.com', ['https://app.streamvessel.com/*'], 'Stream Vessel needs access to its own backend to reach your account connections.');
        });
    });

    it('isGranted() delegates to contains() in extension mode', async () => {
        perms.contains.mockResolvedValue(false);
        expect(await service.isGranted(conn())).toBe(false);
        expect(perms.contains).toHaveBeenCalledWith(['https://s3.wasabisys.com/*', 'https://*.s3.wasabisys.com/*']);
    });

    // The spy in this file is named `perms`, not `hostPermissions`.
    it('ensureOrigins prompts for arbitrary origins with a reason', async () => {
        perms.contains.mockResolvedValue(false);
        prompter.prompt.mockResolvedValue(true);

        const granted = await service.ensureOrigins('app.streamvessel.com', ['https://app.streamvessel.com/*'], 'because');

        expect(granted).toBe(true);
        expect(prompter.prompt).toHaveBeenCalledWith('app.streamvessel.com', ['https://app.streamvessel.com/*'], 'because');
    });
});

describe('HostAccessService dedup', () => {
    let service: HostAccessService;
    let perms: MockedObject<HostPermissions>;
    let prompter: MockedObject<HostGrantPrompter>;
    let connections: MockedObject<S3LocalConnectionService>;
    const originalTarget = environment.target;

    beforeEach(() => {
        perms = spyObj<HostPermissions>('HostPermissions', ['contains', 'request']);
        prompter = spyObj<HostGrantPrompter>('HostGrantPrompter', ['prompt']);
        connections = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['getConnection']);
        connections.getConnection.mockReturnValue(of(conn()));
        service = new HostAccessService(perms, new PackagedOriginAccessService(perms, prompter), connections);
        (environment as any).target = 'extension';
    });

    afterEach(() => {
        (environment as any).target = originalTarget;
    });

    it('opens only one dialog for two concurrent ensureFor calls on same connection', async () => {
        perms.contains.mockResolvedValue(false);
        // Deliberately left PENDING across the assertion below, so the count is
        // read while the prompt is genuinely outstanding — the production state
        // this models is a user staring at an unanswered dialog. `resolveTo(true)`
        // also passes here, but only because the second caller's cache hit is
        // already queued ahead of the `.finally()` cleanup; it no longer tests
        // what a second call does while a prompt is still open.
        let resolvePrompt!: (granted: boolean) => void;
        prompter.prompt.mockReturnValue(new Promise<boolean>(resolve => { resolvePrompt = resolve; }));

        const p1 = service.ensureFor(conn());
        const p2 = service.ensureFor(conn());

        // Allow microtasks (contains() resolves) to flush before asserting.
        await Promise.resolve();
        await Promise.resolve();

        expect(prompter.prompt).toHaveBeenCalledTimes(1);

        resolvePrompt(true);

        expect(await p1).toBe(true);
        expect(await p2).toBe(true);
    });

    it('clears the cache on settle so a denied dialog does not suppress future prompts', async () => {
        perms.contains.mockResolvedValue(false);
        prompter.prompt.mockResolvedValue(false);

        expect(await service.ensureFor(conn())).toBe(false);
        expect(await service.ensureFor(conn())).toBe(false);

        // Both calls saw their own prompt (cache cleared between).
        expect(prompter.prompt).toHaveBeenCalledTimes(2);
    });

    it('does not consult the inFlight cache when contains() already returns true', async () => {
        perms.contains.mockResolvedValue(true);
        expect(await service.ensureFor(conn())).toBe(true);
        expect(await service.ensureFor(conn())).toBe(true);
        expect(prompter.prompt).not.toHaveBeenCalled();
    });
});

describe('HostAccessService.recoverMissingGrant', () => {
    let service: HostAccessService;
    let perms: MockedObject<HostPermissions>;
    let prompter: MockedObject<HostGrantPrompter>;
    let connections: MockedObject<S3LocalConnectionService>;
    const originalTarget = environment.target;
    const c = conn();

    beforeEach(() => {
        perms = spyObj<HostPermissions>('HostPermissions', ['contains', 'request']);
        prompter = spyObj<HostGrantPrompter>('HostGrantPrompter', ['prompt']);
        connections = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['getConnection']);
        connections.getConnection.mockReturnValue(of(c));
        service = new HostAccessService(perms, new PackagedOriginAccessService(perms, prompter), connections);
        (environment as any).target = 'extension';
    });

    afterEach(() => {
        (environment as any).target = originalTarget;
    });

    it('passes through success unchanged', async () => {
        const op = vi.fn().mockReturnValue(of('OK'));
        expect(await firstValueFrom(service.recoverMissingGrant(c, op))).toBe('OK');
        expect(op).toHaveBeenCalledTimes(1);
        expect(perms.contains).not.toHaveBeenCalled();
    });

    it('rethrows a non-connectivity error without consulting permissions', async () => {
        const err = { name: 'AccessDenied', message: 'no' };
        const op = vi.fn().mockReturnValue(throwError(() => err));
        await expect(firstValueFrom(service.recoverMissingGrant(c, op))).rejects.toEqual(err);
        expect(perms.contains).not.toHaveBeenCalled();
    });

    it('rethrows a connectivity error when the host IS granted (genuine connectivity)', async () => {
        perms.contains.mockResolvedValue(true);
        const err = { name: 'HostNameError', message: 'x' };
        const op = vi.fn().mockReturnValue(throwError(() => err));
        await expect(firstValueFrom(service.recoverMissingGrant(c, op))).rejects.toEqual(err);
        expect(prompter.prompt).not.toHaveBeenCalled();
    });

    it('opens the priming dialog and retries on grant', async () => {
        perms.contains.mockResolvedValue(false);
        prompter.prompt.mockResolvedValue(true);
        // After the prompt resolves, ensureFor in the actual implementation
        // re-checks contains() inside the prompt path — but here we control
        // ensureFor via the prompter: prompt() resolves true.
        const op = vi.fn().mockReturnValueOnce(throwError(() => ({ name: 'TypeError' }))).mockReturnValueOnce(// first attempt fails
        of('OK'));
        expect(await firstValueFrom(service.recoverMissingGrant(c, op))).toBe('OK');
        expect(op).toHaveBeenCalledTimes(2);
        expect(prompter.prompt).toHaveBeenCalledTimes(1);
    });

    // Rethrowing the original made a decline read as a connection failure, which is
    // retryable — and the retry re-opens the dialog the user just dismissed.
    it('reports a declined dialog as a refusal, naming the host', async () => {
        perms.contains.mockResolvedValue(false);
        prompter.prompt.mockResolvedValue(false);
        const op = vi.fn().mockReturnValue(throwError(() => ({ name: 'HostNameError' })));

        const failure = await firstValueFrom(service.recoverMissingGrant(c, op))
            .then(() => null, (err: unknown) => err);

        expect(failure instanceof HostGrantDeniedError).toBe(true);
        expect((failure as HostGrantDeniedError).host).toBe('s3.wasabisys.com');
        expect(op).toHaveBeenCalledTimes(1);
    });

    it('propagates the retry failure if the second op() also fails', async () => {
        perms.contains.mockResolvedValue(false);
        prompter.prompt.mockResolvedValue(true);
        const firstErr = { name: 'TypeError' };
        const secondErr = { name: 'TypeError', message: 'still blocked' };
        const op = vi.fn().mockReturnValueOnce(throwError(() => firstErr)).mockReturnValueOnce(throwError(() => secondErr));
        await expect(firstValueFrom(service.recoverMissingGrant(c, op))).rejects.toEqual(secondErr);
        expect(op).toHaveBeenCalledTimes(2);
        expect(prompter.prompt).toHaveBeenCalledTimes(1);
    });
});

describe('HostAccessService.recoverByConnectionId', () => {
    let service: HostAccessService;
    let perms: MockedObject<HostPermissions>;
    let prompter: MockedObject<HostGrantPrompter>;
    let connections: MockedObject<S3LocalConnectionService>;
    const originalTarget = environment.target;
    const c = conn();

    beforeEach(() => {
        perms = spyObj<HostPermissions>('HostPermissions', ['contains', 'request']);
        prompter = spyObj<HostGrantPrompter>('HostGrantPrompter', ['prompt']);
        connections = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['getConnection']);
        connections.getConnection.mockReturnValue(of(c));
        service = new HostAccessService(perms, new PackagedOriginAccessService(perms, prompter), connections);
        (environment as any).target = 'extension';
    });

    afterEach(() => {
        (environment as any).target = originalTarget;
    });

    it('resolves the connection then delegates to recoverMissingGrant', async () => {
        perms.contains.mockResolvedValue(true);
        const op = vi.fn().mockReturnValue(of('OK'));
        expect(await firstValueFrom(service.recoverByConnectionId('cid-1', op))).toBe('OK');
        expect(connections.getConnection).toHaveBeenCalledWith('cid-1');
    });

    it('runs recovery when the resolved connection is missing the grant', async () => {
        perms.contains.mockResolvedValue(false);
        prompter.prompt.mockResolvedValue(true);
        const op = vi.fn().mockReturnValueOnce(throwError(() => ({ name: 'TypeError' }))).mockReturnValueOnce(of('OK'));
        expect(await firstValueFrom(service.recoverByConnectionId('cid-2', op))).toBe('OK');
        expect(op).toHaveBeenCalledTimes(2);
    });

    it('errors immediately when the connection cannot be resolved (null)', async () => {
        connections.getConnection.mockReturnValue(of(null as any));
        const op = vi.fn();
        await expect(firstValueFrom(service.recoverByConnectionId('missing', op))).rejects.toThrowError(/Connection not found: missing/);
        expect(op).not.toHaveBeenCalled();
    });

    it('propagates an error from getConnection unchanged', async () => {
        const storageErr = new Error('storage failure');
        connections.getConnection.mockReturnValue(throwError(() => storageErr));
        const op = vi.fn();
        await expect(firstValueFrom(service.recoverByConnectionId('any', op))).rejects.toEqual(storageErr);
        expect(op).not.toHaveBeenCalled();
    });
});

/**
 * Nothing once gave host access back, so every server a user ever
 * connected to stayed granted after they disconnected it.
 */
describe('HostAccessService.release', () => {
    let service: HostAccessService;
    let perms: MockedObject<HostPermissions>;
    let connections: MockedObject<S3LocalConnectionService>;
    const originalTarget = environment.target;

    const dav = (connectionId: string, baseUrl: string) => ({
        connectionId, connectionName: connectionId, connector: 'webdav', baseUrl,
        username: 'alice', provider: 'nextcloud', type: ConnectionTypeEnum.local,
    }) as any;

    beforeEach(() => {
        perms = spyObj<HostPermissions>('HostPermissions', ['contains', 'request', 'remove']);
        perms.remove.mockResolvedValue(true);
        connections = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['getConnection']);
        service = new HostAccessService(perms, new PackagedOriginAccessService(perms, spyObj<HostGrantPrompter>('HostGrantPrompter', ['prompt'])), connections);
        (environment as any).target = 'extension';
    });

    afterEach(() => {
        (environment as any).target = originalTarget;
    });

    it('gives back the origin of the last connection using a server', async () => {
        await service.release(dav('a', 'https://cloud.example.com/'), []);

        expect(perms.remove).toHaveBeenCalledWith(['https://cloud.example.com/*']);
    });

    /**
     * The case that makes this worth doing carefully rather than at all. One Nextcloud
     * host commonly carries two connections — a personal folder and a shared one — and
     * revoking on the first deletion would break the second with no way back except
     * re-granting through a prompt the user has no reason to expect.
     */
    it('keeps a server another connection is still pointed at', async () => {
        await service.release(dav('a', 'https://cloud.example.com/remote.php/dav/files/alice/'), [dav('b', 'https://cloud.example.com/remote.php/dav/files/team/')]);

        expect(perms.remove).not.toHaveBeenCalled();
    });

    it('does nothing at all outside the extension, where nothing was granted', async () => {
        (environment as any).target = 'web';

        await service.release(dav('a', 'https://cloud.example.com/'), []);

        expect(perms.remove).not.toHaveBeenCalled();
    });

    /**
     * Chrome refuses to remove an origin backed by a required permission. The connection
     * is already deleted by the time this runs, so a rejection here must not surface as a
     * failed deletion — an untidy grant is repaired the next time that host is deleted.
     */
    it('swallows a refusal rather than failing the deletion', async () => {
        perms.remove.mockRejectedValue(new Error('not an optional permission'));

        await expect(service.release(dav('a', 'https://cloud.example.com/'), [])).resolves.not.toThrow();
    });
});
