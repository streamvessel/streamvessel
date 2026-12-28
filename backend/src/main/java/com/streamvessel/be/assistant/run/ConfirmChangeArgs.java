package com.streamvessel.be.assistant.run;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;
import java.util.UUID;
import lombok.Builder;

/**
 * The arguments of the {@code confirm_change} call the web app renders as a card. Never sent to the
 * AI service. {@code toolCallId} is the change's own tool call, whose events come once the card is
 * answered (or dropped), in the run that runs or refuses it. {@code canStoreConsent} is false for a write beyond the bucket on screen: consent
 * never covers one, so the card offers only Allow once and Don't do it. {@code objects} is null when
 * a folder could not be counted. A copy or move names where it goes:
 * {@code destinationPrefix} for a folder (empty for the bucket root), {@code destinationKey} for one
 * file. {@code objectsAtDestination}, on an overwriting copy or move: the objects already in the
 * destination folder, or 1 when the destination file exists; null when unknown. {@code overwrites} is true when files already
 * at the destination are replaced: an overwrite, or a move told to overwrite. {@code storageClass} is
 * the class a storage class change asks for.
 */
@Builder(toBuilder = true)
@JsonInclude(JsonInclude.Include.NON_NULL)
public record ConfirmChangeArgs(
        String confirmationId,
        String toolCallId,
        ChangeAction action,
        ChangePlace connection,
        ChangePlace destination,
        List<String> keys,
        String prefix,
        String destinationPrefix,
        String destinationKey,
        String storageClass,
        Long objects,
        Long bytes,
        Long objectsAtDestination,
        ConfirmCardVersioning versioning,
        boolean overwrites,
        boolean canStoreConsent,
        boolean canTurnOnVersioning,
        boolean canAskOwner,
        String owner) {

    /** A connection and one bucket on it. */
    public record ChangePlace(UUID connectionId, String connectionName, String bucket) {}
}
