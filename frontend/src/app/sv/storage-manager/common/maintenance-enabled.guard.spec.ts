import { TestBed } from '@angular/core/testing';
import { FeaturesService } from '../../../service/features.service';
import { maintenanceEnabledGuard } from './maintenance-enabled.guard';

describe('maintenanceEnabledGuard', () => {
    const configure = (enabled: boolean) => TestBed.configureTestingModule({
        providers: [{ provide: FeaturesService, useValue: { isEnabled: (flag: string) => flag === 'MAINTENANCE' && enabled } }]
    });
    const runGuard = () => TestBed.runInInjectionContext(() => maintenanceEnabledGuard({} as any, [], {} as any));

    it('matches the route when the flag is on', () => {
        configure(true);
        expect(runGuard()).toBe(true);
    });

    it('does not match when the flag is off, so the visit falls through to not-found', () => {
        configure(false);
        expect(runGuard()).toBe(false);
    });
});
