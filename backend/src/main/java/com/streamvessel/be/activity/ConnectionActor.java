package com.streamvessel.be.activity;

import com.streamvessel.be.service.share.ConnectionAccess;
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

    /**
     * Who acts on {@code access}'s connection: its owner or a share's recipient, through
     * {@code channel}. The token's id and name are null on the web.
     */
    public static ConnectionActor acting(
            ConnectionAccess access, Long actorUserId, ActivityChannel channel, UUID tokenId, String tokenName) {
        return new ConnectionActor(
                access.connection().getId(),
                access.connection().getUserId(),
                actorUserId,
                access.owner() ? ActorKind.OWNER : ActorKind.RECIPIENT,
                channel,
                tokenId,
                tokenName);
    }

    public static ConnectionActor owner(UUID connectionId, Long ownerUserId) {
        return new ConnectionActor(
                connectionId, ownerUserId, ownerUserId, ActorKind.OWNER, ActivityChannel.WEB, null, null);
    }
}
