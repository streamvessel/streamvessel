import { ConnectorId } from '../../connectors/connector-id';

/**
 * A contract operation this connector never serves, on any target. Distinct from
 * UnsupportedOnTarget, which means a given build cannot serve it: widening that
 * class's target union would make a target check start matching connector refusals.
 */
export class UnsupportedByConnector extends Error {
    constructor(readonly operation: string, readonly connector: ConnectorId) {
        super(`'${operation}' is not supported by ${connector}`);
        this.name = 'UnsupportedByConnector';
    }
}
