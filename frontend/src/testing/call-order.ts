import type { MockInstance } from 'vitest';

type Spy = MockInstance<(...args: any[]) => any> | ((...args: any[]) => any);

/**
 * Jasmine's toHaveBeenCalledBefore: both spies ran, and the first ran before the second did.
 * Comparing the bare call orders would pass when the second never ran (`Math.min()` is Infinity).
 */
export function expectCalledBefore(first: Spy, second: Spy): void {
    const firstOrder = vi.mocked(first).mock.invocationCallOrder;
    const secondOrder = vi.mocked(second).mock.invocationCallOrder;
    expect(first, 'the first spy ran').toHaveBeenCalled();
    expect(second, 'the second spy ran').toHaveBeenCalled();
    expect(Math.min(...firstOrder), 'the first spy ran before the second').toBeLessThan(Math.min(...secondOrder));
}
