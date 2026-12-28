package com.streamvessel.be.service.storage.azure;

import java.time.Instant;

/** What one relayed link allows. A field that does not apply to the action is null. */
public record AzureRelayTicket(
        Action action,
        String container,
        String blob,
        Instant expiresAt,
        String contentDisposition,
        String contentType,
        String blockId) {

    static AzureRelayTicket get(
            String container, String blob, Instant expiresAt, String contentDisposition, String contentType) {
        return new AzureRelayTicket(Action.GET, container, blob, expiresAt, contentDisposition, contentType, null);
    }

    static AzureRelayTicket put(boolean createOnly, String container, String blob, Instant expiresAt) {
        Action action = createOnly ? Action.CREATE : Action.PUT;
        return new AzureRelayTicket(action, container, blob, expiresAt, null, null, null);
    }

    static AzureRelayTicket putBlock(String container, String blob, Instant expiresAt, String blockId) {
        return new AzureRelayTicket(Action.PUT_BLOCK, container, blob, expiresAt, null, null, blockId);
    }

    public enum Action {
        GET,
        PUT,
        CREATE,
        PUT_BLOCK
    }
}
