import type { Mock } from 'vitest';
import { WebAnonymousProbe } from './web-anonymous-probe';

describe('WebAnonymousProbe', () => {
    let adapter: WebAnonymousProbe;
    let fetchSpy: Mock;

    beforeEach(() => {
        adapter = new WebAnonymousProbe();
        fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(() => undefined);
    });

    it('reports available as false', () => {
        expect(adapter.available).toBe(false);
    });

    it('resolves rather than rejecting', async () => {
        await expect(adapter.get('https://bucket.example.com/')).resolves.not.toThrow();
    });

    it('resolves status 0 with failure blocked', async () => {
        const answer = await adapter.get('https://bucket.example.com/');
        expect(answer).toEqual({ status: 0, failure: 'blocked' });
    });

    it('never touches the network', async () => {
        await adapter.get('https://bucket.example.com/', { Range: 'bytes=0-0' });
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});
