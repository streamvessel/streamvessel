import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { inject } from "@angular/core";
import { Observable } from "rxjs";
import { AuthService } from "./auth.service";
import { map } from "rxjs/operators";
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from "../route-constants";

export const isLoggedOutGuard: CanActivateFn = (route, state): Observable<boolean | UrlTree> => {
    const authService = inject(AuthService);
    const router = inject(Router);

    return authService.isUserLoggedIn().pipe(map((status) =>
        status ? router.createUrlTree([AFTER_LOGIN_AND_REGISTRATION_PATH]) : true));
}
