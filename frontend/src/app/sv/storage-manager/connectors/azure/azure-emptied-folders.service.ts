import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';
import { backendBase } from '../../../../service/backend-url';
import { ConnectionScope } from '../../common/connection-scope';
import { scopeParams } from '../s3/backend/wire-params';

/** Asks the backend to remove the folders a move emptied on an account connection. */
@Injectable({ providedIn: 'root' })
export class AzureEmptiedFoldersService {

    constructor(private http: HttpClient) {
    }

    /** At most 1000 folders to a request. Answers those still there. */
    remove(scope: ConnectionScope, folders: readonly string[]): Observable<string[]> {
        return this.http.post<{ kept: string[] }>(`${backendBase()}/api/s3/object/folder/emptied`, { folders }, {
            params: scopeParams(scope),
        }).pipe(map(({ kept }) => kept));
    }
}
