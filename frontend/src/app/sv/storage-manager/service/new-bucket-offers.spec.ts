import { NewBucketOffers } from './new-bucket-offers';

describe('NewBucketOffers', () => {
    it('answers from its own scope first, then from the one above', () => {
        const shell = new NewBucketOffers();
        const pane = new NewBucketOffers(shell);
        const fromShell = vi.fn();
        const fromPane = vi.fn();

        shell.offer('c1', 'shell-selector', fromShell);
        expect(pane.opener('c1'), 'the wide tree-table\'s selector').toBe(fromShell);

        pane.offer('c1', 'pane-selector', fromPane);
        expect(pane.opener('c1')).toBe(fromPane);
        expect(shell.opener('c1'), 'never from a scope below').toBe(fromShell);
    });

    // Two panes on one empty connection each have a scope, so one closing leaves the other's.
    it('keeps a sibling scope\'s offer when one selector withdraws', () => {
        const a = new NewBucketOffers();
        const b = new NewBucketOffers();
        a.offer('c1', 'a', () => undefined);
        b.offer('c1', 'b', () => undefined);

        b.withdraw('b');

        expect(a.opener('c1')).toBeDefined();
        expect(b.opener('c1')).toBeUndefined();
        expect(a.opener(null)).toBeUndefined();
    });

    // The body says why nothing is open, with the selector's own retry, from any pane under it.
    it('carries a failed bucket list, and takes it back with the offers', () => {
        const shell = new NewBucketOffers();
        const pane = new NewBucketOffers(shell);
        const retry = vi.fn();
        const problem = { cause: 'network' as const, title: 'Could not reach the storage', detail: 'Check it.' };

        shell.fail('c1', 'selector', problem, retry);
        expect(pane.failure('c1')?.problem).toBe(problem);
        pane.failure('c1')!.retry();
        expect(retry).toHaveBeenCalledTimes(1);

        shell.withdraw('selector');
        expect(pane.failure('c1')).toBeUndefined();
        expect(pane.failure(null)).toBeUndefined();
    });
});
