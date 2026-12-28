import { Injectable, NgZone } from '@angular/core';
import { HttpErrorResponse, HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Observable, throwError } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { AuthTokenService } from '../service/auth-token.service';
import { backendBase } from '../service/backend-url';

@Injectable()
export class AuthTokenInterceptor implements HttpInterceptor {

    constructor(private tokens: AuthTokenService, private zone: NgZone) {
    }

    intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
        const token = this.tokens.token;
        if (!token || !this.isAuthorized(req)) {
            return next.handle(req);
        }

        const cloned = req.clone({ headers: req.headers.set('Authorization', `Bearer ${token}`) });
        return next.handle(cloned).pipe(
            catchError(error => {
                if (error instanceof HttpErrorResponse && error.status === 401) {
                    // Inside the zone whatever the caller's: the sign-in page is drawn from there.
                    this.zone.run(() => void (this.isRevoke(req) ? this.tokens.clear() : this.tokens.invalidate()));
                }
                return throwError(() => error);
            }),
        );
    }

    // Mirrors the server's bearer chain.
    private isAuthorized(req: HttpRequest<any>): boolean {
        const path = this.backendPath(req.url);
        return path !== null
            && (path.startsWith('/api/') || (req.method === 'GET' && path === '/auth') || this.isRevoke(req));
    }

    private isRevoke(req: HttpRequest<any>): boolean {
        return req.method === 'DELETE' && this.backendPath(req.url) === '/auth/token';
    }

    /** Null off the backend origin — a presigned PUT must never carry the account bearer. */
    private backendPath(url: string): string | null {
        if (!url.startsWith(backendBase() + '/')) {
            return null;
        }
        return url.slice(backendBase().length).split('?')[0].split('#')[0];
    }
}
