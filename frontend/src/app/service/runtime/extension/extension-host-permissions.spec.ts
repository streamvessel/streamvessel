import type { Mock } from 'vitest';
import { ExtensionHostPermissions } from './extension-host-permissions';

describe('ExtensionHostPermissions', () => {
    let adapter: ExtensionHostPermissions;
    let containsSpy: Mock;
    let requestSpy: Mock;
    let originalPermissions: any;

    beforeEach(() => {
        originalPermissions = (chrome as any).permissions;
        containsSpy = vi.fn().mockResolvedValue(true);
        requestSpy = vi.fn().mockResolvedValue(true);
        (chrome as any).permissions = { contains: containsSpy, request: requestSpy };
        adapter = new ExtensionHostPermissions();
    });

    afterEach(() => {
        (chrome as any).permissions = originalPermissions;
    });

    it('contains() delegates to chrome.permissions.contains with the origins', async () => {
        const result = await adapter.contains(['https://*.amazonaws.com/*']);
        expect(containsSpy).toHaveBeenCalledWith({ origins: ['https://*.amazonaws.com/*'] });
        expect(result).toBe(true);
    });

    it('request() delegates to chrome.permissions.request with the origins', async () => {
        requestSpy.mockResolvedValue(false);
        const result = await adapter.request(['https://s3.wasabisys.com/*']);
        expect(requestSpy).toHaveBeenCalledWith({ origins: ['https://s3.wasabisys.com/*'] });
        expect(result).toBe(false);
    });
});
