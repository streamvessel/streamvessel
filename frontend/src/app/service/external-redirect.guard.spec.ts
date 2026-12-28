import { TestBed } from '@angular/core/testing';
import { DOCUMENT } from '@angular/core';
import { externalRedirectGuard } from './external-redirect.guard';

describe('externalRedirectGuard', () => {

    it('replaces the document location with the target URL and blocks activation', () => {
        const replace = vi.fn();
        TestBed.configureTestingModule({
            providers: [
                { provide: DOCUMENT, useValue: { location: { replace } } }
            ]
        });

        const result = TestBed.runInInjectionContext(() => externalRedirectGuard('https://streamvessel.com/tos')(null as any, null as any));

        expect(replace).toHaveBeenCalledWith('https://streamvessel.com/tos');
        expect(result).toBe(false);
    });
});
