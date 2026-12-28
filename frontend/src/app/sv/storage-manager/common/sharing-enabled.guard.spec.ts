import { TestBed } from '@angular/core/testing';
import { FeaturesService } from '../../../service/features.service';
import { sharingEnabledGuard } from './sharing-enabled.guard';

describe('sharingEnabledGuard', () => {

    // Karma reads environment.ts, where CONNECTION_SHARING is already on, so the ambient
    // flag would make either outcome look right. Stub it instead.
    const configure = (enabled: boolean) => TestBed.configureTestingModule({
        providers: [{ provide: FeaturesService, useValue: { isEnabled: () => enabled } }]
    });

    const runGuard = () => TestBed.runInInjectionContext(() => sharingEnabledGuard({} as any, [], {} as any));

    it('matches the route when the sharing flag is on', () => {
        configure(true);

        expect(runGuard()).toBe(true);
    });

    it('does not match when the sharing flag is off', () => {
        configure(false);

        expect(runGuard()).toBe(false);
    });
});
