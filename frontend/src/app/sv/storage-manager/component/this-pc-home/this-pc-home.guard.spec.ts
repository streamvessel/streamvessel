import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree } from '@angular/router';
import { FeaturesService } from '../../../../service/features.service';
import { LocalDisk } from '../../../../service/runtime/local-disk';
import { environment } from '../../../../../environments/environment';
import { thisPcHomeGuard } from './this-pc-home.guard';

describe('thisPcHomeGuard', () => {
    const originalTarget = environment.target;
    const run = (available: boolean, desktop: boolean, flag = true) => {
        environment.target = desktop ? 'desktop' : 'web';
        TestBed.configureTestingModule({
            providers: [
                { provide: FeaturesService, useValue: { isEnabled: () => flag } },
                { provide: LocalDisk, useValue: { available } },
            ],
        });
        return TestBed.runInInjectionContext(() =>
            thisPcHomeGuard({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot));
    };

    afterEach(() => { environment.target = originalTarget; });

    it('lets the starting view open where This PC is served', () => {
        expect(run(true, true)).toBe(true);
    });

    it('sends the app home where there is no This PC', () => {
        for (const [available, desktop, flag] of [[false, true, true], [true, false, true], [true, true, false]]) {
            TestBed.resetTestingModule();
            const result = run(available, desktop, flag);
            expect(result).toBeInstanceOf(UrlTree);
            expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe('/');
        }
    });
});
