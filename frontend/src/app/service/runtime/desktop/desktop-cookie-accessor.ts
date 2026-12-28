import { Injectable } from '@angular/core';
import { Observable, of } from 'rxjs';
import { CookieAccessor } from '../cookie-accessor';

@Injectable()
export class DesktopCookieAccessor extends CookieAccessor {
    get(_url: string, _name: string): Observable<{ value: string } | null> {
        return of(null);
    }
}
