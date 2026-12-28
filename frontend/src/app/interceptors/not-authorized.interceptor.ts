import { Injectable, NgZone } from '@angular/core';
import { HttpErrorResponse, HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { catchError, Observable, throwError } from 'rxjs';
import { AuthService } from "../service/auth.service";
import { usesClientToken } from "../service/client-token";
import { HANDLES_UNAUTHORIZED } from "./http-context-tokens";

@Injectable()
export class NotAuthorizedInterceptor implements HttpInterceptor {

    constructor(private authService: AuthService, private zone: NgZone) {
    }

    intercept(request: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
        // A packaged client's 401 is AuthTokenInterceptor's; the page stays.
        if (usesClientToken() || request.url.indexOf('/be/api') === -1 || request.context.get(HANDLES_UNAUTHORIZED))
            return next.handle(request);

        return next.handle(request).pipe(
            catchError((error: HttpErrorResponse) => {
                if (error.status === 401) {
                    // The sign-in is drawn only from inside the zone, and the call may come from outside it.
                    this.zone.run(() => this.authService.login(undefined, 'forced'));
                }
                return throwError(() => error);
            })
        );
    }
}
