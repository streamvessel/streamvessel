import { Component, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { RuntimeInfo } from '../../service/runtime/runtime-info';
import { BannerSlot } from '../../extension-points/banner-slot.service';

const CLAIMANT = 'storage-warning';

/**
 * Says so while the desktop app keeps credentials in plain text: safeStorage was
 * unavailable, so every secret key saved goes into storage.json in the clear. It has no
 * dismiss, because the state it reports lasts as long as the app runs. It claims the shared banner
 * slot, which the account prompt checks before asking; the rate prompt does not, and never shows
 * on desktop.
 */
@Component({
    selector: 'app-storage-warning-banner',
    templateUrl: './storage-warning-banner.component.html',
    styleUrls: ['./storage-warning-banner.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class StorageWarningBannerComponent implements OnDestroy {
    readonly visible: boolean;

    constructor(runtime: RuntimeInfo, private slot: BannerSlot) {
        this.visible = runtime.credentialEncryptionUnavailable();
        this.slot.set(CLAIMANT, this.visible);
    }

    ngOnDestroy(): void {
        this.slot.set(CLAIMANT, false);
    }
}
