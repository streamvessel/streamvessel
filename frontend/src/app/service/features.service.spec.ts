import { environment } from '../../environments/environment';
import { FEATURE_OVERRIDE_STORAGE_KEY } from './feature-overrides';
import { FeaturesService } from './features.service';

describe('FeaturesService', () => {

    afterEach(() => {
        sessionStorage.removeItem(FEATURE_OVERRIDE_STORAGE_KEY);
    });

    it('reports an unknown flag as disabled', () => {
        expect(new FeaturesService().isEnabled('NO_SUCH_FLAG')).toBe(false);
    });

    it('lets a session override turn a flag on', () => {
        sessionStorage.setItem(FEATURE_OVERRIDE_STORAGE_KEY, '{"GOOGLE_DRIVE":true}');

        expect(new FeaturesService().isEnabled('GOOGLE_DRIVE')).toBe(true);
    });

    it('lets a session override turn a default-on flag off', () => {
        sessionStorage.setItem(FEATURE_OVERRIDE_STORAGE_KEY, '{"MAINTENANCE":false}');

        expect(new FeaturesService().isEnabled('MAINTENANCE')).toBe(false);
    });

    it('leaves flags the override does not name on their environment value', () => {
        sessionStorage.setItem(FEATURE_OVERRIDE_STORAGE_KEY, '{"GOOGLE_DRIVE":true}');

        expect(new FeaturesService().isEnabled('MAINTENANCE'))
            .toBe(environment.features.MAINTENANCE === 'on');
    });

    it('never lets an override hide login, even from storage', () => {
        sessionStorage.setItem(FEATURE_OVERRIDE_STORAGE_KEY, '{"DISABLE_LOGIN":true}');

        expect(new FeaturesService().isEnabled('DISABLE_LOGIN')).toBe(false);
    });

    it('lets an override restore login on a build that disables it', () => {
        const original = environment.features.DISABLE_LOGIN;
        environment.features.DISABLE_LOGIN = 'on';
        sessionStorage.setItem(FEATURE_OVERRIDE_STORAGE_KEY, '{"DISABLE_LOGIN":false}');
        try {
            expect(new FeaturesService().isEnabled('DISABLE_LOGIN')).toBe(false);
        }
        finally {
            environment.features.DISABLE_LOGIN = original;
        }
    });

    it('reads coming soon from the environment, as not enabled', () => {
        const original = environment.features.ZOOM;
        environment.features.ZOOM = 'coming-soon';
        try {
            const features = new FeaturesService();
            expect(features.state('ZOOM')).toBe('coming-soon');
            expect(features.isEnabled('ZOOM')).toBe(false);
        }
        finally {
            environment.features.ZOOM = original;
        }
    });

    it('reads a boolean left in an environment file as on or off', () => {
        const original = environment.features.ZOOM;
        (environment.features as Record<string, unknown>)['ZOOM'] = true;
        try {
            expect(new FeaturesService().state('ZOOM')).toBe('on');
        }
        finally {
            environment.features.ZOOM = original;
        }
    });

    it('lets a session override make a flag coming soon', () => {
        sessionStorage.setItem(FEATURE_OVERRIDE_STORAGE_KEY, '{"MAINTENANCE":"coming-soon"}');

        expect(new FeaturesService().state('MAINTENANCE')).toBe('coming-soon');
    });

    // The one test that proves the service reads the real page url, not just storage.
    it('takes overrides from the live url', () => {
        const original = location.href;
        history.replaceState(null, '', '?features=GOOGLE_DRIVE,-MAINTENANCE');
        try {
            const features = new FeaturesService();

            expect(features.isEnabled('GOOGLE_DRIVE')).toBe(true);
            expect(features.isEnabled('MAINTENANCE')).toBe(false);
        }
        finally {
            history.replaceState(null, '', original);
        }
    });
});
