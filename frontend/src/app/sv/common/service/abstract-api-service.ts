import {HttpClient} from "@angular/common/http";
import {Injectable} from "@angular/core";
import { backendBase } from '../../../service/backend-url';

@Injectable({
    providedIn: 'root'
})
export abstract class AbstractApiService {

    abstract API_ROUTE: string;

    constructor(protected http: HttpClient) {
    }

    protected getApiRoute() {
        return backendBase() + '/api' + this.API_ROUTE;
    }
}
