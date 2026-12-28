import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { inject } from "@angular/core";
import { Observable } from "rxjs";
import { AccountService } from "./account.service";
import { map } from "rxjs/operators";

export const isRegistrationCompletedGuard: CanActivateFn = (route, state): Observable<boolean | UrlTree > => {
    const router = inject(Router);
    const accountService = inject(AccountService);
    return accountService.getRegistrationCompleted().pipe(map((isRegistrationCompleted) => {
        return isRegistrationCompleted? true : router.createUrlTree(['my-profile']);
    }));
}
