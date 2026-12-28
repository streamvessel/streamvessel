import { Injectable } from '@angular/core';
import { HttpErrorResponse, HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { catchError, from, Observable, switchMap, throwError } from 'rxjs';
import { backendBase, backendHostLabel, backendOriginPattern } from '../service/backend-url';
import { HostGrantDeniedError, usesClientToken } from '../service/client-token';
import { PackagedOriginAccessService } from '../service/packaged-origin-access.service';

@Injectable()
export class BackendAccessInterceptor implements HttpInterceptor {

    /** A refusal is never remembered: four other paths can obtain the grant mid-session. */
    private granted = false;

    constructor(private access: PackagedOriginAccessService) {
    }

    intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
        if (!usesClientToken() || !req.url.startsWith(backendBase() + '/')) {
            return next.handle(req);
        }
        if (this.granted) {
            return this.send(req, next);
        }
        return this.checkGrant().pipe(
            switchMap(granted => {
                if (!granted) {
                    return this.refuse();
                }
                this.granted = true;
                return this.send(req, next);
            }),
        );
    }

    private send(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
        return next.handle(req).pipe(
            catchError(error => {
                // Chrome sends a blocked request as a web page would, so it comes back as a
                // status 0 that an offline machine produces too. Only asking tells them apart.
                if (!(error instanceof HttpErrorResponse) || error.status !== 0) {
                    return throwError(() => error);
                }
                return this.checkGrant().pipe(
                    switchMap(granted => {
                        if (granted) {
                            return throwError(() => error);
                        }
                        this.granted = false;
                        return this.refuse();
                    }),
                );
            }),
        );
    }

    private checkGrant(): Observable<boolean> {
        return from(this.access.contains([backendOriginPattern()]));
    }

    private refuse(): Observable<never> {
        return throwError(() => new HostGrantDeniedError(backendHostLabel()));
    }
}
