import { Injectable } from '@angular/core';
import { Observable, of } from 'rxjs';
import { CookieAccessor } from '../cookie-accessor';

/**
 * No-op since the extension manifest dropped the `cookies` permission.
 * Body matches WebCookieAccessor. Class kept for the per-target binding shape
 * so the adapter can be revived if/when chrome.cookies is re-granted.
 */
@Injectable()
export class ExtensionCookieAccessor extends CookieAccessor {
    get(_url: string, _name: string): Observable<{ value: string } | null> {
        return of(null);
    }
}
