import { vi, type MockedObject } from 'vitest';

/**
 * A mock with one `vi.fn()` per named method, each named `<name>.<method>` in failure messages, plus
 * any plain `properties` (streams, fields): Jasmine's `createSpyObj`. A type argument checks the method
 * and property names, not the property values, which are often stand-ins (a stream for a Subject).
 */
export function spyObj<T = any>(
    name: string,
    methods: readonly (keyof NoInfer<T> & string)[],
    properties: { [K in keyof NoInfer<T>]?: unknown } = {}
): MockedObject<T> {
    const spies = Object.fromEntries(methods.map(method => [method, vi.fn().mockName(`${name}.${method}`)]));
    return Object.assign(spies, properties) as unknown as MockedObject<T>;
}
