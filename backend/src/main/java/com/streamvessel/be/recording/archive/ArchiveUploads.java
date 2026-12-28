package com.streamvessel.be.recording.archive;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * Aborts the multipart uploads a rule's copies left open, before its items are deleted: the item is
 * the only record of its upload, whose parts stay billed until aborted. Best effort; the bucket's
 * Unfinished uploads card finds what is left.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ArchiveUploads {

    private final ArchiveItemRepository items;
    private final ArchiveDestinations destinations;

    public void abandon(ArchiveRule rule) {
        for (ArchiveItem item : items.findByRuleIdAndUploadIdIsNotNull(rule.getId())) {
            try {
                destinations
                        .open(rule.getUserId(), item.getDestinationConnectionId(), item.getDestinationBucket())
                        .abortUpload(item.getDestinationKey(), item.getUploadId());
            } catch (RuntimeException e) {
                log.warn(
                        "Could not abort archive upload {} at {} for rule {}",
                        item.getUploadId(),
                        item.getDestinationKey(),
                        rule.getId(),
                        e);
            }
        }
    }
}
