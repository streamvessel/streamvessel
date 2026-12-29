package com.streamvessel.be.activity;

import java.util.UUID;

/** Who acts on which connection, as a row of its activity names them. */
public record ConnectionActor(
        UUID connectionId,
        Long ownerUserId,
        Long actorUserId,
        ActorKind kind,
        ActivityChannel channel,
        UUID tokenId,
        String tokenName) {

    public static ConnectionActor owner(UUID connectionId, Long ownerUserId) {
        return new ConnectionActor(
                connectionId, ownerUserId, ownerUserId, ActorKind.OWNER, ActivityChannel.WEB, null, null);
    }
}
