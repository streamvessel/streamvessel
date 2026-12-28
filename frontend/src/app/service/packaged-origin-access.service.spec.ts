import type { MockedObject } from 'vitest';
import { PackagedOriginAccessService } from './packaged-origin-access.service';
import { HostPermissions } from './runtime/host-permissions';
import { HostGrantPrompter } from '../sv/storage-manager/service/host-grant-prompter';
import { environment } from '../../environments/environment';
import { spyObj } from '../../testing/spy-obj';

describe('PackagedOriginAccessService', () => {
    const ORIGINS = ['https://app.streamvessel.com/*'];
    let permissions: MockedObject<HostPermissions>;
    let prompter: MockedObject<HostGrantPrompter>;
    let service: PackagedOriginAccessService;
    let wasTarget: string;

    beforeEach(() => {
        wasTarget = environment.target;
        environment.target = 'extension';
        permissions = spyObj<HostPermissions>('HostPermissions', ['contains', 'request']);
        prompter = spyObj<HostGrantPrompter>('HostGrantPrompter', ['prompt']);
        service = new PackagedOriginAccessService(permissions, prompter);
    });

    afterEach(() => {
        environment.target = wasTarget;
    });

    it('short-circuits on the web build without touching the runtime seams', async () => {
        environment.target = 'web';

        await expect(service.ensureOrigins('host', ORIGINS)).resolves.toEqual(true);
        expect(permissions.contains).not.toHaveBeenCalled();
        expect(prompter.prompt).not.toHaveBeenCalled();
    });

    it('does not prompt when the origins are already granted', async () => {
        permissions.contains.mockResolvedValue(true);

        await expect(service.ensureOrigins('host', ORIGINS)).resolves.toEqual(true);
        expect(prompter.prompt).not.toHaveBeenCalled();
    });

    it('prompts when they are not', async () => {
        permissions.contains.mockResolvedValue(false);
        prompter.prompt.mockResolvedValue(true);

        await expect(service.ensureOrigins('host', ORIGINS, 'why')).resolves.toEqual(true);
        expect(prompter.prompt).toHaveBeenCalledTimes(1);
        expect(prompter.prompt).toHaveBeenCalledWith('host', ORIGINS, 'why');
    });

    // Two callers racing must not open two native prompts.
    it('dedups concurrent prompts for the same origins', async () => {
        permissions.contains.mockResolvedValue(false);
        let resolve!: (granted: boolean) => void;
        prompter.prompt.mockReturnValue(new Promise(r => (resolve = r)));

        const first = service.ensureOrigins('host', ORIGINS);
        const second = service.ensureOrigins('host', ORIGINS);
        resolve(true);

        await expect(first).resolves.toEqual(true);
        await expect(second).resolves.toEqual(true);
        expect(prompter.prompt).toHaveBeenCalledTimes(1);
    });

    // A denied dialog must not suppress the next attempt.
    it('prompts again after a denial settles', async () => {
        permissions.contains.mockResolvedValue(false);
        prompter.prompt.mockResolvedValue(false);

        await service.ensureOrigins('host', ORIGINS);
        await service.ensureOrigins('host', ORIGINS);

        expect(prompter.prompt).toHaveBeenCalledTimes(2);
    });

    it('reports a missing grant without prompting', async () => {
        permissions.contains.mockResolvedValue(false);

        await expect(service.contains(ORIGINS)).resolves.toEqual(false);
        expect(prompter.prompt).not.toHaveBeenCalled();
    });

    describe('ensureForTransferUrl', () => {

        it('asks for the host the URL points at', async () => {
            permissions.contains.mockResolvedValue(false);
            prompter.prompt.mockResolvedValue(true);

            await expect(service.ensureForTransferUrl('https://my-bucket.s3.eu-west-1.amazonaws.com/a.bin?sig=1')).resolves.toEqual(true);

            expect(prompter.prompt).toHaveBeenCalledWith('amazonaws.com', ['https://*.amazonaws.com/*'], expect.any(String));
        });

        it('does not ask when the host is already granted', async () => {
            permissions.contains.mockResolvedValue(true);

            await expect(service.ensureForTransferUrl('https://s3.wasabisys.com/b/k')).resolves.toEqual(true);

            expect(prompter.prompt).not.toHaveBeenCalled();
        });

        it('reports a refusal', async () => {
            permissions.contains.mockResolvedValue(false);
            prompter.prompt.mockResolvedValue(false);

            await expect(service.ensureForTransferUrl('https://s3.wasabisys.com/b/k')).resolves.toEqual(false);
        });

        // A connection on this device hands the viewer a blob: URL, which has no host to grant.
        it('asks for nothing when the URL names no host', async () => {
            await expect(service.ensureForTransferUrl('blob:chrome-extension://abc/1')).resolves.toEqual(true);

            expect(permissions.contains).not.toHaveBeenCalled();
            expect(prompter.prompt).not.toHaveBeenCalled();
        });
    });
});
