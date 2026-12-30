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
        String blockId,
        String versionId) {

    static AzureRelayTicket get(
            String container, String blob, Instant expiresAt, String contentDisposition, String contentType) {
        return new AzureRelayTicket(
                Action.GET, container, blob, expiresAt, contentDisposition, contentType, null, null);
    }

    static AzureRelayTicket getVersion(
            String container,
            String blob,
            String versionId,
            Instant expiresAt,
            String contentDisposition,
            String contentType) {
        return new AzureRelayTicket(
                Action.GET_VERSION, container, blob, expiresAt, contentDisposition, contentType, null, versionId);
    }

    static AzureRelayTicket put(boolean createOnly, String container, String blob, Instant expiresAt) {
        Action action = createOnly ? Action.CREATE : Action.PUT;
        return new AzureRelayTicket(action, container, blob, expiresAt, null, null, null, null);
    }

    static AzureRelayTicket putBlock(String container, String blob, Instant expiresAt, String blockId) {
        return new AzureRelayTicket(Action.PUT_BLOCK, container, blob, expiresAt, null, null, blockId, null);
    }

    public enum Action {
        GET,
        /** Not a GET with a version, which a server too old to know versions would answer with the current file. */
        GET_VERSION,
        PUT,
        CREATE,
        PUT_BLOCK
    }
}
