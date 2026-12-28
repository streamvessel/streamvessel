import { TestBed } from '@angular/core/testing';
import { DOCUMENT } from '@angular/core';
import { RuntimeInfo } from '../../service/runtime/runtime-info';
import { StorageWarningBannerComponent } from './storage-warning-banner.component';

describe('StorageWarningBannerComponent', () => {
    function render(unavailable: boolean) {
        TestBed.configureTestingModule({
            declarations: [StorageWarningBannerComponent],
            providers: [{ provide: RuntimeInfo, useValue: { credentialEncryptionUnavailable: () => unavailable } }],
        });
        const fixture = TestBed.createComponent(StorageWarningBannerComponent);
        fixture.detectChanges();
        return fixture;
    }

    function slotClaimed(): boolean {
        return TestBed.inject(DOCUMENT).body.classList.contains('has-engagement-banner');
    }

    it('shows and claims the banner slot while credentials are stored unencrypted', () => {
        const fixture = render(true);
        expect(fixture.nativeElement.querySelector('[data-testid="storage-warning-banner"]')).not.toBeNull();
        expect(slotClaimed()).toBe(true);

        fixture.destroy();
        expect(slotClaimed()).toBe(false);
    });

    it('stays out of the way when they are encrypted', () => {
        const fixture = render(false);
        expect(fixture.nativeElement.querySelector('[data-testid="storage-warning-banner"]')).toBeNull();
        expect(slotClaimed()).toBe(false);
    });
});
