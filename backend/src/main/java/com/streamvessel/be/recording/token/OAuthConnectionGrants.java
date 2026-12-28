package com.streamvessel.be.recording.token;

import com.streamvessel.be.service.account.ConnectionGrant;
import com.streamvessel.be.service.account.ConnectionGrants;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/** How each OAuth connection was granted, whichever provider holds its tokens. */
@Service
@RequiredArgsConstructor
public class OAuthConnectionGrants implements ConnectionGrants {

    private final OAuthConnectionTokenRepository tokens;

    @Override
    public Map<UUID, ConnectionGrant> grantsOf(Collection<UUID> connectionIds) {
        Map<UUID, ConnectionGrant> grants = new HashMap<>();
        if (connectionIds.isEmpty()) {
            return grants;
        }
        for (OAuthConnectionToken row : tokens.findAllByConnectionIdIn(connectionIds)) {
            grants.put(row.getConnectionId(), new ConnectionGrant(row.getGrantKind(), row.getStatus()));
        }
        return grants;
    }
}
