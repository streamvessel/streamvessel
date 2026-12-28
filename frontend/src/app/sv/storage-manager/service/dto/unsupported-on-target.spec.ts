import { UnsupportedOnTarget } from './unsupported-on-target';

describe('UnsupportedOnTarget', () => {
    it('names the operation and the target that cannot serve it', () => {
        const error = new UnsupportedOnTarget('getObjectStream', 'web');

        expect(error.operation).toBe('getObjectStream');
        expect(error.target).toBe('web');
        expect(error.message).toBe(`'getObjectStream' is not supported on the web target`);
        expect(error.name).toBe('UnsupportedOnTarget');
    });
});
