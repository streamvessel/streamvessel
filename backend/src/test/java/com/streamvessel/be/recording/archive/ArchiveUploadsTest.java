package com.streamvessel.be.recording.archive;

import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class ArchiveUploadsTest {

    private static final UUID RULE = UUID.fromString("99999999-2222-3333-4444-555555555555");
    private static final UUID FIRST = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final UUID SECOND = UUID.fromString("22222222-2222-3333-4444-555555555555");

    private final ArchiveItemRepository items = mock(ArchiveItemRepository.class);
    private final ArchiveDestinations destinations = mock(ArchiveDestinations.class);
    private final ArchiveUploads uploads = new ArchiveUploads(items, destinations);

    private static ArchiveItem open(UUID connection, String key, String uploadId) {
        ArchiveItem item = new ArchiveItem();
        item.setDestinationConnectionId(connection);
        item.setDestinationBucket("bucket");
        item.setDestinationKey(key);
        item.setUploadId(uploadId);
        return item;
    }

    @Test
    void everyOpenUploadIsAbortedWhereItWasOpenedEvenWhenOneCannotBe() {
        ArchiveRule rule = new ArchiveRule();
        rule.setId(RULE);
        rule.setUserId(7L);
        when(items.findByRuleIdAndUploadIdIsNotNull(RULE))
                .thenReturn(List.of(open(FIRST, "a.mp4", "u1"), open(SECOND, "b.mp4", "u2")));
        ArchiveDestination gone = mock(ArchiveDestination.class);
        doThrow(new IllegalStateException("bucket gone")).when(gone).abortUpload("a.mp4", "u1");
        ArchiveDestination fine = mock(ArchiveDestination.class);
        when(destinations.open(7L, FIRST, "bucket")).thenReturn(gone);
        when(destinations.open(eq(7L), eq(SECOND), eq("bucket"))).thenReturn(fine);

        uploads.abandon(rule);

        // The first refusal is logged, not thrown, so the second upload is still aborted.
        verify(gone).abortUpload("a.mp4", "u1");
        verify(fine).abortUpload("b.mp4", "u2");
    }
}
