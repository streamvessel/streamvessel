import type { MatcherState } from '@vitest/expect';
import { arrayBufferEquality, equals, iterableEquality, sparseArrayEquality, typeEquality } from '@vitest/expect';

/**
 * Jasmine's equality for `toEqual` and the `toHaveBeenCalledWith` family: a key whose value is
 * `undefined` counts, and so does an object's class. Vitest's own versions ignore both, so a spec
 * that means "this key is absent" or "this is a Foo" would pass when it is not. These are
 * `toStrictEqual`'s rules, applied where Jasmine applied them.
 */
const strictlyEqual = (state: MatcherState, received: unknown, expected: unknown): boolean =>
    equals(received, expected, [...state.customTesters, iterableEquality, typeEquality, sparseArrayEquality, arrayBufferEquality], true);

/** The spy's calls. Anything that is not a mock is refused, even under `.not`, as Vitest's own matchers do,
 * or `expect(() => {}).not.toHaveBeenCalledWith(x)` would pass on a spy that was never set up. */
function callsOf(spy: unknown): unknown[][] {
    const calls = (spy as { mock?: { calls?: unknown } } | undefined)?.mock?.calls;
    if (typeof spy !== 'function' || !Array.isArray(calls)) {
        throw new TypeError(`${String(spy)} is not a spy or a call to a spy!`);
    }
    return calls;
}

function outcome(state: MatcherState, what: string, pass: boolean, actual: unknown, expected: unknown) {
    const wanted = state.isNot ? `not ${what}` : what;
    return {
        pass,
        message: () => `expected ${wanted}, with undefined keys and classes compared (Jasmine's equality)`,
        actual,
        expected
    };
}

expect.extend({
    toEqual(received: unknown, expected: unknown) {
        return outcome(this, 'equal values', strictlyEqual(this, received, expected), received, expected);
    },
    toHaveBeenCalledWith(spy: unknown, ...args: unknown[]) {
        const calls = callsOf(spy);
        return outcome(this, 'a call with these arguments', calls.some(call => strictlyEqual(this, call, args)), calls, [args]);
    },
    toHaveBeenLastCalledWith(spy: unknown, ...args: unknown[]) {
        const last = callsOf(spy).at(-1);
        return outcome(this, 'the last call to have these arguments', !!last && strictlyEqual(this, last, args), last, args);
    },
    toHaveBeenNthCalledWith(spy: unknown, nth: number, ...args: unknown[]) {
        const call = callsOf(spy)[nth - 1];
        return outcome(this, `call ${nth} to have these arguments`, !!call && strictlyEqual(this, call, args), call, args);
    },
    toHaveBeenCalledExactlyOnceWith(spy: unknown, ...args: unknown[]) {
        const calls = callsOf(spy);
        return outcome(this, 'exactly one call, with these arguments', calls.length === 1 && strictlyEqual(this, calls[0], args), calls, [args]);
    }
});
