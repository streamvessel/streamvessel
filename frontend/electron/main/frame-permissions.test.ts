import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { frameMayUsePermission, refuseFramePermissions } from './frame-permissions';
import { VIEWER_ORIGIN } from './viewer-protocol';

describe('frameMayUsePermission', () => {
    it('keeps the app window\'s own', () => {
        assert.equal(frameMayUsePermission({ isMainFrame: true, requestingUrl: 'file:///app/dist/electron/index.html' }), true);
    });

    it('refuses any frame, the viewers\' scheme, and a request that does not say where it is from', () => {
        assert.equal(frameMayUsePermission({ isMainFrame: false, requestingUrl: `${VIEWER_ORIGIN}/assets/media-viewer/image.html` }), false);
        assert.equal(frameMayUsePermission({ isMainFrame: false, requestingUrl: 'file:///app/dist/electron/index.html' }), false);
        assert.equal(frameMayUsePermission({ isMainFrame: true, requestingUrl: `${VIEWER_ORIGIN}/assets/pdf-viewer/viewer.html` }), false);
        assert.equal(frameMayUsePermission({}), false);
    });
});

describe('refuseFramePermissions', () => {
    it('answers requests and checks through the same rule', () => {
        let request: ((...args: never[]) => void) | undefined;
        let check: ((...args: never[]) => boolean) | undefined;
        refuseFramePermissions({
            setPermissionRequestHandler: handler => { request = handler as never; },
            setPermissionCheckHandler: handler => { check = handler as never; },
        });
        const answers: boolean[] = [];
        const frame = { isMainFrame: false, requestingUrl: `${VIEWER_ORIGIN}/assets/media-viewer/media.html` };
        (request as (...args: unknown[]) => void)(null, 'media', (granted: boolean) => answers.push(granted), frame);
        (request as (...args: unknown[]) => void)(null, 'notifications', (granted: boolean) => answers.push(granted),
            { isMainFrame: true, requestingUrl: 'file:///app/index.html' });
        assert.deepEqual(answers, [false, true]);
        assert.equal((check as (...args: unknown[]) => boolean)(null, 'notifications', 'null', frame), false);
    });
});
