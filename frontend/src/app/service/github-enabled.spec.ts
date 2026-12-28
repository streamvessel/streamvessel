import { environment } from '../../environments/environment';
import { githubEnabled } from './github-enabled';
import { FeaturesService } from './features.service';

const on = { isEnabled: () => true } as unknown as FeaturesService;
const off = { isEnabled: () => false } as unknown as FeaturesService;

describe('githubEnabled', () => {
    let saved: any;

    beforeEach(() => {
        const { github, target } = environment;
        saved = { github, target };
    });

    afterEach(() => Object.assign(environment, saved));

    function env(over: Record<string, unknown>): void {
        Object.assign(environment, {
            github: { clientId: 'test-client' }, target: 'web', ...over,
        });
    }

    it('reaches GitHub from the extension', () => {
        env({ target: 'extension' });
        expect(githubEnabled(on)).toBe(true);
    });

    it('follows the flag on every app', () => {
        for (const target of ['web', 'extension', 'desktop']) {
            env({ target });
            expect(githubEnabled(on), target).toBe(true);
            expect(githubEnabled(off), target).toBe(false);
        }
    });

    it('needs the flag and a client id', () => {
        env({ target: 'extension' });
        expect(githubEnabled(off)).toBe(false);
        env({ target: 'extension', github: undefined });
        expect(githubEnabled(on)).toBe(false);
    });
});
