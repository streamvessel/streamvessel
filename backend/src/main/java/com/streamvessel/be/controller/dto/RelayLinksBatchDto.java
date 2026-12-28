package com.streamvessel.be.controller.dto;

import com.streamvessel.be.service.model.RelayedObjectLinks;
import java.util.List;

/** Each object's relay links, in request order; every link lasts at least {@code expiresInMinutes}. */
public record RelayLinksBatchDto(List<Relay> relays, int expiresInMinutes) {

    public record Relay(String sourceKey, String key, RelayLinksDto links) {

        public static Relay of(RelayedObjectLinks relayed) {
            return new Relay(
                    relayed.object().sourceKey(), relayed.object().key(), RelayLinksDto.of(relayed.links(), null));
        }
    }
}
