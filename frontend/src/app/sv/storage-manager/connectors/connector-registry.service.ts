import { Injectable, Injector, NgZone, Type } from '@angular/core';
import { ConnectionScope } from '../common/connection-scope';
import { Connector } from './connector';
import { DEFAULT_CONNECTOR, ConnectorId } from './connector-id';
import { withLoneFileViews } from './lone-file-views';
import { atVersion } from './version-views';

/** Types, not instances: constructing a connector at module load pulls its whole
 *  dispatcher chain and NullInjector-fails specs that do not import RuntimeModule. */
@Injectable({ providedIn: 'root' })
export class ConnectorRegistry {

    private readonly types = new Map<ConnectorId, Type<Connector>>();
    /** Each connector as `for` hands it out: with a lone `.gz` or `.zst` viewable (`withLoneFileViews`). */
    private readonly viewed = new WeakMap<Connector, Connector>();
    /** The connector at one file's older version, per version, for the one viewer that shows it. */
    private readonly atVersions = new WeakMap<Connector, Map<string, Connector>>();

    constructor(private injector: Injector) {
    }

    // A drag payload's `connector` is dropped at parse (explorer-drag-payload.ts): the drop
    // takes it from the pane the drag left, or else from the connection as this device saved it
    // (`FileCopyMoveService.savedSourceConnector`). This PC is saved nowhere, so its connector
    // alone is allow-listed in the parse. Drive has no pane — it is only ever a transfer
    // destination — so nothing can drag to it.
    register(id: ConnectorId, type: Type<Connector>): void {
        this.types.set(id, type);
    }

    for(scope: ConnectionScope): Connector {
        const id = scope.connector ?? DEFAULT_CONNECTOR;
        const type = this.types.get(id);
        if (!type) {
            throw new Error(`No connector registered for '${id}'`);
        }
        const connector = this.injector.get(type);
        // One wrapper per connector, so a caller that compares what it was given sees one instance.
        let viewed = this.viewed.get(connector);
        if (!viewed) {
            viewed = withLoneFileViews(connector, this.injector.get(NgZone));
            this.viewed.set(connector, viewed);
        }
        return scope.version ? this.atVersion(viewed, scope) : viewed;
    }

    /** One wrapper per version, as per connector: a viewer asks for its connector on every read. */
    private atVersion(viewed: Connector, scope: ConnectionScope): Connector {
        let versions = this.atVersions.get(viewed);
        if (!versions) {
            versions = new Map();
            this.atVersions.set(viewed, versions);
        }
        const pin = JSON.stringify([scope.version.key, scope.version.versionId, scope.version.label]);
        let pinned = versions.get(pin);
        if (!pinned) {
            // A viewer opens one version at a time; a few kept is enough to hand back the same one.
            if (versions.size >= 20) { versions.delete(versions.keys().next().value); }
            pinned = atVersion(viewed, scope.version);
            versions.set(pin, pinned);
        }
        return pinned;
    }
}
