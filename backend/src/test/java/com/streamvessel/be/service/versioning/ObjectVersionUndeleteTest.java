package com.streamvessel.be.service.versioning;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.activity.ConnectionActivityAction;
import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.controller.dto.UndeleteRequest;
import com.streamvessel.be.controller.dto.UndeleteResultDto;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.DeleteMarkerNotLatestException;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.NewestVersionArchivedException;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Instant;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/** Undelete and purge in the service, over a stubbed gateway; the storage side is in the IT. */
class ObjectVersionUndeleteTest {
    private static final ConnectionActor ACTOR =
            ConnectionActor.owner(UUID.fromString("00000000-0000-0000-0000-000000000001"), 1L);
    private final ConnectionActivityRecorder activity = mock(ConnectionActivityRecorder.class);

    private static final String BUCKET = "bucket";
    private static final Instant AT = Instant.parse("2026-12-21T12:00:00Z");

    private final StorageGateway gw = mock(StorageGateway.class);
    private final ObjectVersionService service = new ObjectVersionService(mock(S3Service.class), activity);

    private static ObjectVersion marker(String key, String id, boolean latest) {
        return new ObjectVersion(key, id, latest, true, null, AT, null, null);
    }

    private static ObjectVersion version(String key, String id, boolean latest) {
        return new ObjectVersion(key, id, latest, false, 3L, AT, "\"" + id + "\"", "STANDARD");
    }

    private void history(String key, ObjectVersion... entries) {
        when(gw.listKeyVersionsPage(eq(BUCKET), eq(key), anyInt(), any(), any()))
                .thenReturn(new ObjectVersionPage(List.of(entries), List.of(), null, null));
    }

    private UndeleteResultDto undeleteKeys(String... keys) {
        return service.undelete(gw, ACTOR, BUCKET, new UndeleteRequest(List.of(keys), null, null));
    }

    @Test
    void aFileWhoseNewestVersionIsArchivedStopsNoOther() {
        history("a.txt", marker("a.txt", "m", true), version("a.txt", "v", false));
        history("b.txt", marker("b.txt", "m", true), version("b.txt", "v", false));
        doThrow(new NewestVersionArchivedException("a.txt")).when(gw).removeDeleteMarker(BUCKET, "a.txt", "m");

        UndeleteResultDto result = undeleteKeys("a.txt", "b.txt");

        assertThat(result.archived()).containsExactly("a.txt");
        assertThat(result.restored()).containsExactly("b.txt");
    }

    @Test
    void everyStackedMarkerAboveTheNewestVersionGoesNewestFirst() {
        history("a.txt", marker("a.txt", "m2", true), marker("a.txt", "m1", false), version("a.txt", "v1", false));

        UndeleteResultDto result = undeleteKeys("a.txt");

        assertThat(result.restored()).containsExactly("a.txt");
        var order = inOrder(gw);
        order.verify(gw).removeDeleteMarker(BUCKET, "a.txt", "m2");
        order.verify(gw).removeDeleteMarker(BUCKET, "a.txt", "m1");
    }

    @Test
    void aBlankKeyAmongTheKeysChangesNothing() {
        history("a.txt", marker("a.txt", "m1", true), version("a.txt", "v1", false));

        assertThatThrownBy(() -> undeleteKeys("a.txt", " ")).isInstanceOf(ResponseStatusException.class);

        verify(gw, never()).removeDeleteMarker(anyString(), anyString(), anyString());
    }

    @Test
    void aKeyTheScopeRefusesChangesNothingForTheKeysBeforeIt() {
        history("a.txt", marker("a.txt", "m1", true), version("a.txt", "v1", false));
        when(gw.listKeyVersionsPage(eq(BUCKET), eq("outside/b.txt"), anyInt(), any(), any()))
                .thenThrow(ScopeDeniedException.outOfScope());

        assertThatThrownBy(() -> undeleteKeys("a.txt", "outside/b.txt")).isInstanceOf(ScopeDeniedException.class);

        verify(gw, never()).removeDeleteMarker(anyString(), anyString(), anyString());
    }

    @Test
    void markersOverNoVersionLeaveNothingToRestoreAndRemoveNothing() {
        history("a.txt", marker("a.txt", "m1", true));

        UndeleteResultDto result = undeleteKeys("a.txt");

        assertThat(result.nothingToRestore()).containsExactly("a.txt");
        verify(gw, never()).removeDeleteMarker(anyString(), anyString(), anyString());
    }

    @Test
    void aFileWrittenAgainIsNotDeletedAndNeverTurnsIntoARestore() {
        history("a.txt", version("a.txt", "v2", true), marker("a.txt", "m1", false), version("a.txt", "v1", false));

        UndeleteResultDto result = undeleteKeys("a.txt");

        assertThat(result.notDeleted()).containsExactly("a.txt");
        verify(gw, never()).removeDeleteMarker(anyString(), anyString(), anyString());
    }

    @Test
    void aFileWrittenBetweenTheListingAndTheRemovalIsNotDeleted() {
        history("a.txt", marker("a.txt", "m1", true), version("a.txt", "v1", false));
        doThrow(new DeleteMarkerNotLatestException("a.txt")).when(gw).removeDeleteMarker(BUCKET, "a.txt", "m1");

        assertThat(undeleteKeys("a.txt").notDeleted()).containsExactly("a.txt");
    }

    @Test
    void aFileWithNoHistoryLeftHasNothingToRestore() {
        history("a.txt");

        assertThat(undeleteKeys("a.txt").nothingToRestore()).containsExactly("a.txt");
    }

    @Test
    void aFailureIsReportedAfterRecordingWhatCameBack() {
        history("a.txt", marker("a.txt", "m1", true), version("a.txt", "v1", false));
        history("b.txt", marker("b.txt", "m2", true), version("b.txt", "v2", false));
        doThrow(new IllegalStateException("broken")).when(gw).removeDeleteMarker(BUCKET, "b.txt", "m2");

        assertThatThrownBy(() -> undeleteKeys("a.txt", "b.txt")).hasMessage("broken");
        verify(activity).recordDone(ACTOR, ConnectionActivityAction.UNDELETE, BUCKET, "a.txt", null, null);
    }

    @Test
    void aLowerMarkerThatIsNoLongerNewestLeavesTheFileRestored() {
        history("a.txt", marker("a.txt", "m2", true), marker("a.txt", "m1", false), version("a.txt", "v2", false));
        doThrow(new DeleteMarkerNotLatestException("a.txt")).when(gw).removeDeleteMarker(BUCKET, "a.txt", "m1");

        UndeleteResultDto result = undeleteKeys("a.txt");

        assertThat(result.restored()).containsExactly("a.txt");
        assertThat(result.notDeleted()).isEmpty();
        verify(gw).removeDeleteMarker(BUCKET, "a.txt", "m2");
    }

    @Test
    void aMarkerStackAcrossPagesIsFollowedToItsVersion() {
        when(gw.listKeyVersionsPage(eq(BUCKET), eq("a.txt"), anyInt(), isNull(), isNull()))
                .thenReturn(new ObjectVersionPage(List.of(marker("a.txt", "m2", true)), List.of(), "a.txt", "m2"));
        when(gw.listKeyVersionsPage(eq(BUCKET), eq("a.txt"), anyInt(), eq("a.txt"), eq("m2")))
                .thenReturn(new ObjectVersionPage(
                        List.of(marker("a.txt", "m1", false), version("a.txt", "v1", false)), List.of(), null, null));

        assertThat(undeleteKeys("a.txt").restored()).containsExactly("a.txt");
        verify(gw).removeDeleteMarker(BUCKET, "a.txt", "m1");
    }

    @Test
    void aPrefixPageUndeletesItsDeletedKeysAndHandsBackTheLastKeyAsTheCursor() {
        when(gw.listVersionsPage(eq(BUCKET), eq("docs/"), isNull(), anyInt(), isNull(), isNull()))
                .thenReturn(new ObjectVersionPage(
                        List.of(
                                marker("docs/a.txt", "m1", true),
                                version("docs/a.txt", "v1", false),
                                version("docs/b.txt", "v5", true)),
                        List.of(),
                        "docs/b.txt",
                        "v5"));

        UndeleteResultDto result = service.undelete(gw, ACTOR, BUCKET, new UndeleteRequest(null, "docs/", null));

        assertThat(result.restored()).containsExactly("docs/a.txt");
        assertThat(result.nextKeyMarker()).isEqualTo("docs/b.txt");
        verify(gw, never()).listKeyVersionsPage(any(), any(), anyInt(), any(), any());
    }

    @Test
    void aFileWhoseVersionIsPastThePrefixPageIsReadOnItsOwn() {
        when(gw.listVersionsPage(eq(BUCKET), eq("docs/"), isNull(), anyInt(), isNull(), isNull()))
                .thenReturn(new ObjectVersionPage(
                        List.of(marker("docs/a.txt", "m2", true)), List.of(), "docs/a.txt", "m2"));
        history(
                "docs/a.txt",
                marker("docs/a.txt", "m2", true),
                marker("docs/a.txt", "m1", false),
                version("docs/a.txt", "v1", false));

        UndeleteResultDto result = service.undelete(gw, ACTOR, BUCKET, new UndeleteRequest(null, "docs/", null));

        assertThat(result.restored()).containsExactly("docs/a.txt");
        verify(gw).removeDeleteMarker(BUCKET, "docs/a.txt", "m1");
    }

    @Test
    void aPrefixPageWhoseKeyStartedOnAnEarlierPageLeavesIt() {
        when(gw.listVersionsPage(eq(BUCKET), eq("docs/"), isNull(), anyInt(), eq("docs/a.txt"), isNull()))
                .thenReturn(new ObjectVersionPage(List.of(marker("docs/c.txt", "m9", false)), List.of(), null, null));

        UndeleteResultDto result =
                service.undelete(gw, ACTOR, BUCKET, new UndeleteRequest(null, "docs/", "docs/a.txt"));

        assertThat(result.restored()).isEmpty();
        assertThat(result.nextKeyMarker()).isNull();
    }

    @Test
    void keysAndPrefixTogetherOrNeitherIsABadRequest() {
        assertThatThrownBy(() -> service.undelete(gw, ACTOR, BUCKET, new UndeleteRequest(List.of("a"), "p/", null)))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> service.undelete(gw, ACTOR, BUCKET, new UndeleteRequest(List.of(), null, null)))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void aKeyTheScopeWillNotLetBeWrittenBackChangesNothingForTheKeysBeforeIt() {
        history("a.txt", marker("a.txt", "m1", true), version("a.txt", "v1", false));
        history("read-only/b.txt", marker("read-only/b.txt", "m2", true), version("read-only/b.txt", "v2", false));
        doThrow(ScopeDeniedException.share()).when(gw).requireMayRemoveDeleteMarker(BUCKET, "read-only/b.txt", "m2");

        assertThatThrownBy(() -> undeleteKeys("a.txt", "read-only/b.txt")).isInstanceOf(ScopeDeniedException.class);

        verify(gw, never()).removeDeleteMarker(anyString(), anyString(), anyString());
        verify(activity, never()).recordDone(any(), any(), any(), any(), any(), any());
    }

    @Test
    void aPurgeTheCallerMayNotMakeIsNeitherRecordedNorSent() {
        doThrow(ScopeDeniedException.share()).when(gw).requireMayPurge(BUCKET, "a.txt");

        assertThatThrownBy(() -> service.purge(gw, ACTOR, BUCKET, "a.txt", "v1"))
                .isInstanceOf(ScopeDeniedException.class);

        verify(activity, never()).startPurge(any(), any(), any(), any(), any());
        verify(gw, never()).getObjectVersionMetadata(any(), any(), any());
        verify(gw, never()).deleteObjectVersion(any(), any(), any(), any());
    }

    @Test
    void aPurgeHandsTheGatewayEverythingSoOnlyTheDecoratorNarrowsIt() {
        service.purge(gw, ACTOR, BUCKET, "a.txt", "v1");

        verify(gw).deleteObjectVersion(BUCKET, "a.txt", "v1", FileOperation.all());
    }

    @Test
    void aPurgeIsRefusedWhenItsActivityRowCannotBeWritten() {
        when(activity.startPurge(ACTOR, BUCKET, "a.txt", "v1", null))
                .thenThrow(new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE));

        assertThatThrownBy(() -> service.purge(gw, ACTOR, BUCKET, "a.txt", "v1"))
                .isInstanceOf(ResponseStatusException.class);

        verify(gw, never()).deleteObjectVersion(any(), any(), any(), any());
    }

    @Test
    void aPurgesRowNamesTheVersionByWhenItWasWritten() {
        Date written = Date.from(Instant.parse("2026-12-20T08:00:00Z"));
        Map<String, Object> raw = new LinkedHashMap<>();
        raw.put("Last-Modified", written);
        when(gw.getObjectVersionMetadata(BUCKET, "a.txt", "v1")).thenReturn(new ObjectMeta(raw, Map.of(), null));
        // A delete marker has nothing to read: its row keeps the id alone.
        when(gw.getObjectVersionMetadata(BUCKET, "b.txt", "m1"))
                .thenThrow(StorageException.service("MethodNotAllowed", 405, "delete marker", null));

        service.purge(gw, ACTOR, BUCKET, "a.txt", "v1");
        service.purge(gw, ACTOR, BUCKET, "b.txt", "m1");

        verify(activity).startPurge(ACTOR, BUCKET, "a.txt", "v1", written.toInstant());
        verify(activity).startPurge(ACTOR, BUCKET, "b.txt", "m1", null);
        verify(gw).deleteObjectVersion(BUCKET, "b.txt", "m1", FileOperation.all());
    }

    @Test
    void aPurgeMarksItsRowWithHowItEnded() {
        when(activity.startPurge(ACTOR, BUCKET, "a.txt", "v1", null)).thenReturn(7L);
        when(activity.startPurge(ACTOR, BUCKET, "b.txt", "v2", null)).thenReturn(8L);
        doThrow(new IllegalStateException("refused"))
                .when(gw)
                .deleteObjectVersion(BUCKET, "b.txt", "v2", FileOperation.all());

        service.purge(gw, ACTOR, BUCKET, "a.txt", "v1");
        assertThatThrownBy(() -> service.purge(gw, ACTOR, BUCKET, "b.txt", "v2"))
                .isInstanceOf(IllegalStateException.class);

        verify(activity).finishPurge(7L, true);
        verify(activity).finishPurge(8L, false);
    }

    @Test
    void eachFileUndeletedIsRecorded() {
        history("a.txt", marker("a.txt", "m1", true), version("a.txt", "v1", false));
        history("b.txt", version("b.txt", "v2", true));

        undeleteKeys("a.txt", "b.txt");

        verify(activity).recordDone(ACTOR, ConnectionActivityAction.UNDELETE, BUCKET, "a.txt", null, null);
        verify(activity, never()).recordDone(ACTOR, ConnectionActivityAction.UNDELETE, BUCKET, "b.txt", null, null);
    }
}
