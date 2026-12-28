import { Observable } from 'rxjs';

export abstract class CookieAccessor {
    abstract get(url: string, name: string): Observable<{ value: string } | null>;
}
