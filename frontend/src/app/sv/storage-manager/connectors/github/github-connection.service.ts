import { Injectable } from '@angular/core';
import { defer, from, map, Observable, tap } from 'rxjs';
import { GitHubApiService } from './github-api.service';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { GitHubConnection } from '../../service/dto/connection';

interface GitHubUser {
    login: string;
}

/**
 * Writing a GitHub record cannot go through S3LocalConnectionService: its field
 * whitelist drops `connector` and `account`, and the record reads back as S3.
 */
@Injectable({ providedIn: 'root' })
export class GitHubConnectionService {

    constructor(private api: GitHubApiService,
                private credentials: CredentialsStorageService,
                private analytics: AnalyticsService) {
    }

    login(connectionId: string): Observable<string> {
        return this.api.get<GitHubUser>(connectionId, '/user').pipe(map(user => user.login));
    }

    /** False when no GitHub connection holds that id, which writes nothing: a connection
     *  deleted while a dialog was open must not be resurrected. */
    async setAccountIfPresent(connectionId: string, account: string): Promise<boolean> {
        const held = await this.credentials.get(connectionId, 'github');
        if (!held) {
            return false;
        }
        await this.credentials.put(connectionId, { ...held, account } as GitHubConnection);
        return true;
    }

    create(connectionName: string, account: string): Observable<string> {
        return defer(() => {
            const connection: GitHubConnection = {
                connectionId: crypto.randomUUID(),
                connectionName,
                connector: 'github',
                account,
                type: ConnectionTypeEnum.local,
            };
            return from(this.credentials.put(connection.connectionId, connection)).pipe(
                map(() => connection.connectionId),
                tap(() => this.analytics.trackGithubConnected()),
            );
        });
    }
}
