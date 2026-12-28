package com.streamvessel.be.service.account;

import java.util.Collection;
import java.util.Map;
import java.util.UUID;

/**
 * Reads the grant behind connections whose provider tokens the backend holds. An interface here so
 * the connection list can report it without depending on the feature that stores the tokens.
 */
public interface ConnectionGrants {

    /** One entry per id that is such a connection; any other id is absent. */
    Map<UUID, ConnectionGrant> grantsOf(Collection<UUID> connectionIds);
}
