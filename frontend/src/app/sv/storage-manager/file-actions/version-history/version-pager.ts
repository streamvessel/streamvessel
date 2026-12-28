import { Observable, map } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { Connector } from '../../connectors/connector';
import { ObjectVersion, VersionCursor } from '../../service/dto/object-version';

/**
 * A file's history, a page at a time: the first page, then the next on Load older, appended. It
 * never walks to the end by itself; `complete` says the last page has come.
 */
export class VersionPager {
    versions: ObjectVersion[] = [];
    private next?: VersionCursor;
    private started = false;

    constructor(private connector: Connector, private scope: ConnectionScope, private key: string) {
    }

    /** The last page has come: no Load older. */
    get complete(): boolean {
        return this.started && !this.next;
    }

    /** Starts again from the newest: after a restore, which adds a version at the top. */
    first(): Observable<ObjectVersion[]> {
        return this.connector.listVersions(this.scope, this.key).pipe(map(page => {
            this.started = true;
            this.versions = page.versions;
            this.next = page.next;
            return this.versions;
        }));
    }

    older(): Observable<ObjectVersion[]> {
        return this.connector.listVersions(this.scope, this.key, this.next).pipe(map(page => {
            this.versions = [...this.versions, ...page.versions];
            this.next = page.next;
            return this.versions;
        }));
    }
}
