import { Observable } from 'rxjs';
import { Connection } from './dto/connection';

/**
 * What connector-neutral code may ask of connection management. Deliberately three
 * methods: create, update, test and the CORS surface are reached only from a
 * connector's own UI, and putting them here would make every connector answer for them.
 *
 * A plain .ts rather than a .d.ts: skipLibCheck suppresses diagnostics in declaration
 * files, so a bad import path in one resolves to `any` instead of erroring.
 */
export interface ConnectionService {

    getConnections(includeShared?: boolean): Observable<Connection[]>;

    getConnection(connectionId: string): Observable<Connection>;

    deleteConnection(connectionId: string): Observable<string>;
}
