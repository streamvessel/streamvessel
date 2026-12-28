import { Injectable } from '@angular/core';
import { HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Observable, switchMap } from 'rxjs';
import { FeaturesService } from "../service/features.service";
import { CookieAccessor } from "../service/runtime/cookie-accessor";
import { backendBase, backendOrigin } from '../service/backend-url';

/**
 * Intercepts HTTP requests to handle CSRF protection in the Chrome extension environment.
 * When running as an extension, it retrieves the XSRF token from cookies and adds it
 * as a header for non-GET/HEAD requests to protect against Cross-Site Request Forgery attacks.
 * For non-extension environment, requests pass through without modification.
 */
@Injectable()
export class CsrfInterceptor implements HttpInterceptor {

    constructor(
        private featuresService: FeaturesService,
        private cookieAccessor: CookieAccessor
    ) {
    }

    intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
        if (this.featuresService.isEnabled("DISABLE_CSRF") || !this.isBackendRequest(req)) {
            return next.handle(req);
        }

        switch (req.method) {
            case 'POST':
            case 'PUT':
            case 'PATCH':
            case 'DELETE':
                return this.cookieAccessor.get(backendOrigin(), 'XSRF-TOKEN')
                    .pipe(
                        switchMap(cookie => {
                            if (cookie?.value) {
                                const cloned = req.clone({
                                    headers: req.headers.set('X-XSRF-TOKEN', cookie.value),
                                    withCredentials: true
                                });
                                return next.handle(cloned);
                            }
                            return next.handle(req);
                        })
                    );
            default:
                return next.handle(req);
        }
    }

    /**
     * Only backend requests carry the CSRF token. This keeps the token (and
     * `withCredentials`) off third-party HttpClient calls such as the GA4
     * Measurement Protocol POST, which would otherwise leak the token or fail
     * CORS preflight.
     */
    private isBackendRequest(req: HttpRequest<any>): boolean {
        return req.url.startsWith(backendBase() + '/');
    }
}
