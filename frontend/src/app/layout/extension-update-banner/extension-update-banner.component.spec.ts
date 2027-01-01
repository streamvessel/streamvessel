import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { ExtensionUpdateBannerComponent } from './extension-update-banner.component';
import { ExtensionUpdateService } from '../../service/extension-update.service';
import { UpdateState } from '../../service/runtime/update-channel';
import { spyObj } from '../../../testing/spy-obj';

describe('ExtensionUpdateBannerComponent', () => {
    let fixture: ComponentFixture<ExtensionUpdateBannerComponent>;
    let updateAvailable$: BehaviorSubject<UpdateState | null>;
    let svc: MockedObject<ExtensionUpdateService>;

    beforeEach(() => {
        updateAvailable$ = new BehaviorSubject<UpdateState | null>(null);
        svc = spyObj<ExtensionUpdateService>('ExtensionUpdateService', ['applyUpdate', 'dismissForSession'], { updateAvailable$: updateAvailable$.asObservable() });

        TestBed.configureTestingModule({
            imports: [ButtonModule],
            declarations: [ExtensionUpdateBannerComponent],
            providers: [{ provide: ExtensionUpdateService, useValue: svc }]
        });

        fixture = TestBed.createComponent(ExtensionUpdateBannerComponent);
    });

    afterEach(() => {
        document.body.classList.remove('has-ext-update-banner');
    });

    it('renders no banner when no update is available', () => {
        fixture.detectChanges();
        const banner = fixture.nativeElement.querySelector('.ext-update-banner');
        expect(banner).toBeNull();
    });

    it('renders the banner when an update is available', () => {
        updateAvailable$.next({ version: '1.2.3', detectedAt: 1000 });
        fixture.detectChanges();
        const banner = fixture.nativeElement.querySelector('.ext-update-banner');
        expect(banner).not.toBeNull();
        const msg = banner.querySelector('.ext-update-banner__msg');
        expect(msg.textContent).toContain('A new version (1.2.3) is available');
    });

    it('calls applyUpdate when Update now is clicked', () => {
        updateAvailable$.next({ version: '1.2.3', detectedAt: 1000 });
        fixture.detectChanges();
        const updateBtn = fixture.nativeElement.querySelector('button.ext-update-apply');
        updateBtn.click();
        expect(svc.applyUpdate).toHaveBeenCalledTimes(1);
    });

    it('offers a download where the app cannot install the update itself', () => {
        updateAvailable$.next({ version: '1.2.3', detectedAt: 1000, manual: true });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('button.ext-update-apply').textContent).toContain('Download');
    });

    it('calls dismissForSession when Later is clicked', () => {
        updateAvailable$.next({ version: '1.2.3', detectedAt: 1000 });
        fixture.detectChanges();
        const laterBtn = fixture.nativeElement.querySelector('button.ext-update-dismiss');
        laterBtn.click();
        expect(svc.dismissForSession).toHaveBeenCalledTimes(1);
    });

    it('hides the banner after the observable emits null', () => {
        updateAvailable$.next({ version: '1.2.3', detectedAt: 1000 });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.ext-update-banner')).not.toBeNull();

        updateAvailable$.next(null);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.ext-update-banner')).toBeNull();
    });

    it('adds has-ext-update-banner class to body when an update is available', () => {
        document.body.classList.remove('has-ext-update-banner');
        updateAvailable$.next({ version: '1.2.3', detectedAt: 1000 });
        fixture.detectChanges();
        expect(document.body.classList.contains('has-ext-update-banner')).toBe(true);
    });

    it('removes has-ext-update-banner class from body when state becomes null', () => {
        updateAvailable$.next({ version: '1.2.3', detectedAt: 1000 });
        fixture.detectChanges();
        expect(document.body.classList.contains('has-ext-update-banner')).toBe(true);

        updateAvailable$.next(null);
        fixture.detectChanges();
        expect(document.body.classList.contains('has-ext-update-banner')).toBe(false);
    });
});
