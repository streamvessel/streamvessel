package com.streamvessel.be.service.storage;

import static com.streamvessel.be.service.storage.FileOperation.DELETE;
import static com.streamvessel.be.service.storage.FileOperation.HISTORY;
import static com.streamvessel.be.service.storage.FileOperation.PURGE;
import static com.streamvessel.be.service.storage.FileOperation.REPLACE;
import static com.streamvessel.be.service.storage.FileOperation.WRITE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.EnumSet;
import org.junit.jupiter.api.Test;

class NewestEntryGuardTest {

    private static ObjectVersion entry(String id, boolean marker) {
        return new ObjectVersion("a.txt", id, true, marker, marker ? null : 3L, Instant.now(), null, null);
    }

    @Test
    void anOlderEntryNeedsOnlyHistoryAndPurge() {
        assertThat(NewestEntryGuard.operationsToPurge(entry("v3", false), "v1"))
                .containsExactlyInAnyOrder(HISTORY, PURGE);
    }

    @Test
    void theLatestVersionAlsoNeedsDeleteBecauseItRollsTheFileBack() {
        assertThat(NewestEntryGuard.operationsToPurge(entry("v3", false), "v3"))
                .containsExactlyInAnyOrder(HISTORY, PURGE, DELETE);
    }

    @Test
    void theLatestMarkerAlsoNeedsWriteAndReplaceBecauseItBringsTheFileBack() {
        assertThat(NewestEntryGuard.operationsToPurge(entry("m1", true), "m1"))
                .containsExactlyInAnyOrder(HISTORY, PURGE, WRITE, REPLACE);
    }

    @Test
    void anyNullIdAlsoNeedsDelete() {
        assertThat(NewestEntryGuard.operationsToPurge(entry("v3", false), "null"))
                .contains(DELETE);
        assertThat(NewestEntryGuard.operationsToPurge(entry("null", true), "null"))
                .containsExactlyInAnyOrder(HISTORY, PURGE, DELETE, WRITE, REPLACE);
    }

    @Test
    void aPurgeOnlyHolderCannotChangeTheCurrentFile() {
        var purgeOnly = EnumSet.of(HISTORY, PURGE);
        assertThatCode(() -> NewestEntryGuard.require(entry("v3", false), "v1", purgeOnly))
                .doesNotThrowAnyException();
        assertThatThrownBy(() -> NewestEntryGuard.require(entry("v3", false), "v3", purgeOnly))
                .isInstanceOfSatisfying(
                        FileOperationDeniedException.class,
                        denied -> assertThat(denied.operation()).isEqualTo(DELETE));
        assertThatThrownBy(() -> NewestEntryGuard.require(entry("m1", true), "m1", purgeOnly))
                .isInstanceOf(FileOperationDeniedException.class);
    }
}
