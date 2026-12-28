import { WebRuntimeInfo } from './web-runtime-info';

describe('WebRuntimeInfo', () => {
    let info: WebRuntimeInfo;

    beforeEach(() => {
        info = new WebRuntimeInfo();
    });

    it('has no client id', () => {
        expect(info.getClientId()).toBeUndefined();
    });

    it('getVersion returns undefined', () => {
        expect(info.getVersion()).toBeUndefined();
    });

    it('applyUpdate throws with the spec message', () => {
        expect(() => info.applyUpdate()).toThrowError('RuntimeInfo.applyUpdate is not available in the web runtime target');
    });
});
