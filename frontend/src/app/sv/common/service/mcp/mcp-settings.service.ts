import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { AbstractApiService } from '../abstract-api-service';
import { McpSettings } from '../dto/McpSettings';

@Injectable({ providedIn: 'root' })
export class McpSettingsService extends AbstractApiService {

    API_ROUTE = '/mcp/settings';

    constructor(http: HttpClient) {
        super(http);
    }

    get(): Observable<McpSettings> {
        return this.http.get<McpSettings>(this.getApiRoute());
    }

    /** Answers the stored value. Switching it off with a client token is refused (403): it needs the web session. */
    setAuditLog(enabled: boolean): Observable<McpSettings> {
        return this.http.put<McpSettings>(this.getApiRoute(), { auditLogEnabled: enabled });
    }
}
