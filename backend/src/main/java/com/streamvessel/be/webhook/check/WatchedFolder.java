package com.streamvessel.be.webhook.check;

import com.streamvessel.be.webhook.WebhookSubscription;
import java.time.Instant;
import java.util.UUID;

/**
 * One automation's watched folder, copied when taken so the folder can be listed without keeping a
 * database transaction open.
 *
 * @param ownerId with {@code tokenId}, who the check acts as
 * @param tokenId the token that created it, or null when created in the web app
 * @param path "" is the whole bucket
 * @param namePattern null means every file
 * @param floor files older than this were already handled by earlier checks
 * @param recentFiles fingerprints of files at or above the floor that were already handled
 * @param revisionWhenTaken the automation's watch revision; a different one at save time means it
 *     changed or another check saved meanwhile, and this result is dropped
 */
record WatchedFolder(
        UUID automationId,
        String automationName,
        Long ownerId,
        UUID tokenId,
        UUID connectionId,
        String bucket,
        String path,
        boolean includeSubfolders,
        String namePattern,
        Instant floor,
        byte[] recentFiles,
        long revisionWhenTaken) {

    static WatchedFolder of(WebhookSubscription automation) {
        return new WatchedFolder(
                automation.getId(),
                automation.getName(),
                automation.getUserId(),
                automation.getTokenId(),
                automation.getConnectionId(),
                automation.getBucket(),
                automation.getPrefix(),
                automation.isRecursive(),
                automation.getGlob(),
                automation.getScanFloor(),
                automation.getScanSeen(),
                automation.getWatchRevision());
    }

    /**
     * A first check records the folder and sends nothing. Every check that lists the folder stores
     * its remembered files, even none, so null means not listed since the watch (re)started.
     */
    boolean isFirstCheck() {
        return recentFiles == null;
    }

    /** Nothing changed it since it was taken: not edited, and no other check saved. */
    boolean isUnchangedIn(WebhookSubscription automation) {
        return revisionWhenTaken == automation.getWatchRevision();
    }
}
