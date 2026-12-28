import { WebHostPermissions } from './web-host-permissions';

describe('WebHostPermissions', () => {
    let adapter: WebHostPermissions;

    beforeEach(() => {
        adapter = new WebHostPermissions();
    });

    it('contains resolves true for any origins', async () => {
        await expect(adapter.contains(['https://*.amazonaws.com/*'])).resolves.toEqual(true);
    });

    it('request resolves true for any origins', async () => {
        await expect(adapter.request(['https://s3.wasabisys.com/*'])).resolves.toEqual(true);
    });
});
