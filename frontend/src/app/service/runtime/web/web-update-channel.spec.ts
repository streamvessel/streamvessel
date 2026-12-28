import { firstValueFrom, NEVER } from 'rxjs';
import { WebUpdateChannel } from './web-update-channel';

describe('WebUpdateChannel', () => {
    let channel: WebUpdateChannel;

    beforeEach(() => {
        channel = new WebUpdateChannel();
    });

    it('isAvailable returns false', () => {
        expect(channel.isAvailable()).toBe(false);
    });

    it('getStoredUpdate emits null and completes', async () => {
        const value = await firstValueFrom(channel.getStoredUpdate());
        expect(value).toBeNull();
    });

    it('storageChanges$ returns NEVER (no emissions)', () => {
        expect(channel.storageChanges$()).toBe(NEVER);
    });

    it('requestUpdateCheck does not throw', () => {
        expect(() => channel.requestUpdateCheck()).not.toThrow();
    });

    it('markReopenAfterUpdate resolves without throwing', async () => {
        await expect(channel.markReopenAfterUpdate('https://example.test/path')).resolves.not.toThrow();
    });

    it('consumePostUpdateToast emits null and completes', async () => {
        const value = await firstValueFrom(channel.consumePostUpdateToast(60000));
        expect(value).toBeNull();
    });
});
