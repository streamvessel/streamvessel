import { inject, Injectable } from '@angular/core';
import { Observable } from "rxjs";
import { AbstractApiService } from "./abstract-api-service";
import { map, tap } from "rxjs/operators";
import { AuthService } from "../../../service/auth.service";
import { ServerFeatures } from "../../../service/server-config/server-features.service";

@Injectable({
    providedIn: 'root'
})
export class AccountService extends AbstractApiService {

    API_ROUTE: string = "/users/me";

    private readonly auth = inject(AuthService);
    private readonly server = inject(ServerFeatures);

    getAccountData(): Observable<any> {
        return this.http.get(this.getApiRoute());
    }

    saveAccountData(accountData): Observable<any> {
        return this.http.post(this.getApiRoute(), accountData).pipe(tap(() => this.auth.registrationChanged()));
    }

    /** As {@link AuthService#registrationCompleted$}, but retried: the route guards read this. */
    getRegistrationCompleted(): Observable<boolean> {
        return this.http.get<{status: boolean}>(this.getApiRoute() + '/registration')
            .pipe(map(response => response.status || !this.server.profilePage()));
    }
}
