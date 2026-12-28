import { Connector } from '../connector';
import { ConnectorRegistry } from '../connector-registry.service';
import { ConnectorId, DEFAULT_CONNECTOR } from '../connector-id';
import { ConnectionScope } from '../../common/connection-scope';

/**
 * The cast is needed because the registry has private members a literal cannot satisfy.
 * `byConnector` overrides the default per connector, which is the only way to express a
 * transfer whose two ends resolve to different connectors.
 */
export function fakeRegistry(connector: Connector,
                             byConnector: Partial<Record<ConnectorId, Connector>> = {}): ConnectorRegistry {
    return {
        for: (scope: ConnectionScope) =>
            byConnector[scope?.connector ?? DEFAULT_CONNECTOR] ?? connector,
    } as unknown as ConnectorRegistry;
}
