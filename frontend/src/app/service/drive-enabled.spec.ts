import { environment } from '../../environments/environment';
import { driveEnabled } from './drive-enabled';
import { FeaturesService } from './features.service';

const on = { isEnabled: () => true } as unknown as FeaturesService;
const off = { isEnabled: () => false } as unknown as FeaturesService;

describe('driveEnabled', () => {
    let saved: any;

    beforeEach(() => {
        const { google, target } = environment;
        saved = { google, target };
    });

    afterEach(() => Object.assign(environment, saved));

    function env(over: Record<string, unknown>): void {
        Object.assign(environment, {
            google: { driveClientId: 'test-client' }, target: 'web', ...over,
        });
    }

    it('reaches Drive from the extension and from the web app alike', () => {
        env({ target: 'extension' });
        expect(driveEnabled(on)).toBe(true);
        env({ target: 'web' });
        expect(driveEnabled(on)).toBe(true);
    });

    it('does not reach Drive from the desktop app, whose redirect address Google does not know', () => {
        env({ target: 'desktop' });
        expect(driveEnabled(on)).toBe(false);
    });

    it('needs the flag and a client id', () => {
        env({ target: 'extension' });
        expect(driveEnabled(off)).toBe(false);
        env({ target: 'extension', google: undefined });
        expect(driveEnabled(on)).toBe(false);
    });
});
