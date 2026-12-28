import { Injectable } from '@angular/core';
import type { Branding } from './branding';

/**
 * A storage provider's branding on its dedicated install, as the topbar and the sign-in page read
 * it. This default has none, so the app shows Stream Vessel's own. `EeModule` binds the one that
 * reads the server's answer, which `implements` this class.
 */
@Injectable({ providedIn: 'root' })
export class BrandingService {

    /** Read per use: the answer arrives after startup on a packaged app and changes with the server. */
    get branding(): Branding | null {
        return null;
    }

    /** The browser could not load this logo: show the name (or the app's own logo) instead. */
    logoFailed(url: string): void {
        // No branding, so no logo.
    }

    /** An app initializer: puts the colours and the name on the page as they arrive or change. */
    start(): void {
        // Nothing to put on the page.
    }
}
