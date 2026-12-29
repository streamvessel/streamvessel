package com.streamvessel.be.recording.archive;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.CompanyConnectionsOffException;
import com.streamvessel.be.recording.RecordingSource;
import com.streamvessel.be.recording.RecordingSources;
import com.streamvessel.be.recording.SourceUser;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.zoom.CompanyZoom;
import com.streamvessel.be.zoom.ZoomClient;
import com.streamvessel.be.zoom.ZoomKind;
import com.streamvessel.be.zoom.ZoomReauthorizeException;
import com.streamvessel.be.zoom.ZoomRecordingSource;
import com.streamvessel.be.zoom.api.ZoomApi;
import com.streamvessel.be.zoom.api.ZoomApiException;
import com.streamvessel.be.zoom.token.ZoomTokenService;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class ArchiveServiceTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID SOURCE = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final UUID DESTINATION = UUID.fromString("22222222-2222-3333-4444-555555555555");

    private final ZoomTokenService tokens = mock(ZoomTokenService.class);
    private final ZoomApi api = mock(ZoomApi.class);
    private final CompanyZoom company = mock(CompanyZoom.class);
    private final Map<String, SourceUser> known = new HashMap<>();
    private final S3ConnectionService connections = mock(S3ConnectionService.class);
    private final ArchiveRuleRepository rules = mock(ArchiveRuleRepository.class);
    private final ArchiveItemRepository items = mock(ArchiveItemRepository.class);
    private final ArchiveUploads uploads = mock(ArchiveUploads.class);
    private final ArchiveService service = new ArchiveService(
            new RecordingSources(List.of(new ZoomRecordingSource(
                    new ZoomClient(tokens, api), tokens, OptionalBean.of(CompanyZoom.class, company)))),
            connections,
            rules,
            items,
            Clock.fixed(NOW, ZoneOffset.UTC),
            uploads);

    @BeforeEach
    void setUp() {
        when(company.resolveUsers(eq(SOURCE), any()))
                .thenAnswer(call -> call.<List<String>>getArgument(1).stream()
                        .map(this::resolve)
                        .toList());
        when(tokens.offered(SOURCE)).thenReturn(true);
        when(tokens.storedKind(SOURCE)).thenReturn(ZoomKind.COMPANY);
        S3ConnectionEntity zoom = new S3ConnectionEntity();
        zoom.setId(SOURCE);
        zoom.setConnector(Connector.ZOOM);
        when(connections.getConnection(1L, SOURCE)).thenReturn(zoom);
        S3ConnectionEntity destination = new S3ConnectionEntity();
        destination.setId(DESTINATION);
        destination.setConnector(Connector.S3);
        when(connections.getConnection(1L, DESTINATION)).thenReturn(destination);
        when(rules.findBySourceConnectionIdAndUserId(SOURCE, 1L)).thenReturn(Optional.empty());
        when(rules.save(any())).thenAnswer(call -> {
            ArchiveRule rule = call.getArgument(0);
            rule.setId(UUID.randomUUID());
            return rule;
        });
    }

    private static ArchiveRuleDto body(String prefix, List<String> kinds, List<String> users, int interval) {
        return body(prefix, kinds, users, interval, "TRASH");
    }

    private static ArchiveRuleDto body(
            String prefix, List<String> kinds, List<String> users, int interval, String afterCopy) {
        return new ArchiveRuleDto(
                DESTINATION,
                "bucket",
                prefix,
                kinds,
                users,
                afterCopy,
                7,
                interval,
                "2026-10-01",
                true,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null);
    }

    @Test
    void aSourceThatTrashesWholeRecordingsMayTrashOnlyWhenEveryKindIsCopied() {
        RecordingSource webex = mock(RecordingSource.class);
        when(webex.connector()).thenReturn(Connector.WEBEX);
        when(webex.displayName()).thenReturn("Webex");
        when(webex.kinds()).thenReturn(Set.of("VIDEO", "AUDIO", "TRANSCRIPT"));
        when(webex.trashesWholeRecordings()).thenReturn(true);
        when(webex.personal(SOURCE)).thenReturn(true);
        when(webex.offered(SOURCE)).thenReturn(true);
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(SOURCE);
        connection.setConnector(Connector.WEBEX);
        when(connections.getConnection(1L, SOURCE)).thenReturn(connection);
        ArchiveService webexService = new ArchiveService(
                new RecordingSources(List.of(webex)),
                connections,
                rules,
                items,
                Clock.fixed(NOW, ZoneOffset.UTC),
                uploads);

        assertBadRequest(() -> webexService.save(1L, SOURCE, Connector.WEBEX, body("", List.of("VIDEO"), null, 24)));
        assertBadRequest(
                () -> webexService.save(1L, SOURCE, Connector.WEBEX, body("", List.of("VIDEO"), null, 24, "DELETE")));
        ArchiveRuleDto saved = webexService.save(
                1L, SOURCE, Connector.WEBEX, body("", List.of("VIDEO", "AUDIO", "TRANSCRIPT"), null, 24));
        assertThat(saved.afterCopy()).isEqualTo("TRASH");
    }

    private static void assertBadRequest(Runnable call) {
        assertThatThrownBy(call::run)
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
    }

    @Test
    void aValidRuleIsSavedNormalizedAndDueNow() {
        ArchiveRuleDto saved = service.save(
                1L, SOURCE, Connector.ZOOM, body("/zoom//recordings", List.of("video", "AUDIO"), null, 24));

        assertThat(saved.destinationPrefix()).isEqualTo("zoom/recordings/");
        assertThat(saved.kinds()).containsExactly("VIDEO", "AUDIO");
        assertThat(saved.userIds()).isNull();
        assertThat(saved.users()).isNull();
        assertThat(saved.nextRunAt()).isEqualTo(NOW.toString());
        assertThat(saved.archiveFrom()).isEqualTo("2026-10-01");
        assertThat(saved.recentFailures()).isEmpty();
    }

    @Test
    void aPersonalRuleNeverKeepsUserIds() {
        when(tokens.storedKind(SOURCE)).thenReturn(ZoomKind.PERSONAL);

        ArchiveRuleDto saved = service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("u1"), 24));

        assertThat(saved.userIds()).isNull();
        assertThat(saved.users()).isNull();
        assertThat(saved.destinationPrefix()).isEmpty();
        verify(company, never()).resolveUsers(any(), any());
    }

    @Test
    void aCompanyRuleKeepsTheChosenUsers() {
        ArchiveRuleDto saved =
                service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("u1", "u2", "u1"), 24));

        assertThat(saved.userIds()).containsExactly("u1", "u2");
    }

    @Test
    void aUserNamedByEmailIsStoredAsZoomIdAndEmail() {
        knows("Ann@Corp.test", "zoom-ann", "ann@corp.test");

        ArchiveRuleDto saved =
                service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("Ann@Corp.test"), 24));

        assertThat(saved.userIds()).containsExactly("zoom-ann");
        assertThat(saved.users()).containsExactly(new ArchiveRuleDto.User("zoom-ann", "ann@corp.test"));
    }

    @Test
    void meIsStoredAsTheConnectingUser() {
        knows("me", "zoom-admin", "admin@corp.test");

        ArchiveRuleDto saved = service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("me"), 24));

        assertThat(saved.users()).containsExactly(new ArchiveRuleDto.User("zoom-admin", "admin@corp.test"));
    }

    @Test
    void aUserZoomDoesNotKnowIsRefusedAndNothingIsSaved() {
        doesNotKnow("zoom-anx");

        assertBadRequest(() ->
                service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("u1", "zoom-anx"), 24)));
        verify(rules, never()).save(any());
    }

    @Test
    void aZoomOutageIsNotTurnedIntoABadRequest() {
        when(company.resolveUsers(any(), any())).thenThrow(new ZoomApiException(503, null, "down"));

        assertThatThrownBy(
                        () -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("u1"), 24)))
                .isInstanceOf(ZoomApiException.class);
        verify(rules, never()).save(any());
    }

    @Test
    void anIdAndItsEmailAreOneUser() {
        knows("zoom-ann", "zoom-ann", "ann@corp.test");
        knows("ann@corp.test", "zoom-ann", "ann@corp.test");

        ArchiveRuleDto saved = service.save(
                1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("zoom-ann", "ann@corp.test"), 24));

        assertThat(saved.userIds()).containsExactly("zoom-ann");
    }

    @Test
    void aUserGoneFromZoomRefusesEvenAnUnchangedSave() {
        ArchiveRule existing = existingWithWatermark();
        existing.setSourceUserIds("zoom-ann");
        existing.setSourceUserEmails("ann@corp.test");
        doesNotKnow("zoom-ann");

        assertBadRequest(
                () -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("zoom-ann"), 24)));
        verify(rules, never()).save(any());
    }

    @Test
    void anUnchangedSaveChecksItsUsersAndKeepsTheWatermark() {
        knows("ann@corp.test", "zoom-ann", "ann@corp.test");
        ArchiveRule existing = existingWithWatermark();
        existing.setSourceUserIds("zoom-ann");
        existing.setSourceUserEmails("ann@corp.test");

        service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("ann@corp.test"), 24));

        verify(company).resolveUsers(SOURCE, List.of("ann@corp.test"));
        assertThat(existing.getSourceUserIds()).isEqualTo("zoom-ann");
        assertThat(existing.getWatermark()).isNotNull();
    }

    @Test
    void removingAndReorderingUsersKeepsIdsAndEmailsAligned() {
        knows("cy@corp.test", "zoom-cy", "cy@corp.test");
        knows("zoom-ann", "zoom-ann", "ann@corp.test");
        ArchiveRule existing = existingWithWatermark();
        existing.setSourceUserIds("zoom-ann,zoom-bob,zoom-cy");
        existing.setSourceUserEmails("ann@corp.test,bob@corp.test,cy@corp.test");

        ArchiveRuleDto saved = service.save(
                1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("cy@corp.test", "zoom-ann"), 24));

        assertThat(existing.getSourceUserIds()).isEqualTo("zoom-cy,zoom-ann");
        assertThat(existing.getSourceUserEmails()).isEqualTo("cy@corp.test,ann@corp.test");
        assertThat(saved.users())
                .containsExactly(
                        new ArchiveRuleDto.User("zoom-cy", "cy@corp.test"),
                        new ArchiveRuleDto.User("zoom-ann", "ann@corp.test"));
    }

    @Test
    void aSaveWhileTheGrantIsRevokedAnswersReauthorize() {
        ArchiveRule existing = existingWithWatermark();
        existing.setSourceUserIds("zoom-ann");
        existing.setSourceUserEmails("ann@corp.test");
        when(company.resolveUsers(any(), any())).thenThrow(new ZoomReauthorizeException(SOURCE));

        assertThatThrownBy(() ->
                        service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("zoom-ann"), 24)))
                .isInstanceOf(ZoomReauthorizeException.class);
        verify(rules, never()).save(any());
    }

    @Test
    void aRuleOfACompanyConnectionThatIsNotOfferedCanBeReadPausedAndDeletedButNotRun() {
        ArchiveRule existing = existingWithWatermark();
        existing.setLastError("an older failure");
        when(tokens.offered(SOURCE)).thenReturn(false);

        assertThat(service.get(1L, SOURCE, Connector.ZOOM).lastError())
                .isEqualTo(CompanyConnectionsOffException.message("Zoom"));
        assertThat(existing.getLastError()).isEqualTo("an older failure");
        assertThatThrownBy(() -> service.runNow(1L, SOURCE, Connector.ZOOM))
                .isInstanceOf(CompanyConnectionsOffException.class);
        assertThatThrownBy(() -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), null, 24)))
                .isInstanceOf(CompanyConnectionsOffException.class);
        verify(rules, never()).save(any());

        assertThat(service.save(1L, SOURCE, Connector.ZOOM, paused(body("", List.of("VIDEO"), null, 24)))
                        .enabled())
                .isFalse();
        service.delete(1L, SOURCE, Connector.ZOOM);
        verify(rules).delete(existing);
    }

    @Test
    void aWebexRuleStoresEachEmailAsItsOwnId() {
        RecordingSource webex = mock(RecordingSource.class);
        when(webex.connector()).thenReturn(Connector.WEBEX);
        when(webex.displayName()).thenReturn("Webex");
        when(webex.kinds()).thenReturn(Set.of("VIDEO"));
        when(webex.resolveUsers(any(), any())).thenCallRealMethod();
        when(webex.offered(SOURCE)).thenReturn(true);
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(SOURCE);
        connection.setConnector(Connector.WEBEX);
        when(connections.getConnection(1L, SOURCE)).thenReturn(connection);
        ArchiveService webexService = new ArchiveService(
                new RecordingSources(List.of(webex)),
                connections,
                rules,
                items,
                Clock.fixed(NOW, ZoneOffset.UTC),
                uploads);

        ArchiveRuleDto saved = webexService.save(
                1L, SOURCE, Connector.WEBEX, body("", List.of("VIDEO"), List.of("ann@corp.test"), 24, "KEEP"));

        assertThat(saved.users()).containsExactly(new ArchiveRuleDto.User("ann@corp.test", "ann@corp.test"));
    }

    @Test
    void aPausedSaveKeepsItsUsersWithoutAskingZoom() {
        ArchiveRule existing = existingWithWatermark();
        existing.setSourceUserIds("zoom-ann");
        existing.setSourceUserEmails("ann@corp.test");
        when(company.resolveUsers(any(), any())).thenThrow(new ZoomReauthorizeException(SOURCE));

        ArchiveRuleDto saved = service.save(
                1L, SOURCE, Connector.ZOOM, paused(body("", List.of("VIDEO"), List.of("ann@corp.test"), 24)));

        assertThat(saved.enabled()).isFalse();
        assertThat(saved.users()).containsExactly(new ArchiveRuleDto.User("zoom-ann", "ann@corp.test"));
        verify(company, never()).resolveUsers(any(), any());
    }

    @Test
    void aPausedSaveStillChecksAUserItAdds() {
        doesNotKnow("bob@corp.test");
        ArchiveRule existing = existingWithWatermark();
        existing.setSourceUserIds("zoom-ann");
        existing.setSourceUserEmails("ann@corp.test");

        assertBadRequest(() -> service.save(
                1L,
                SOURCE,
                Connector.ZOOM,
                paused(body("", List.of("VIDEO"), List.of("zoom-ann", "bob@corp.test"), 24))));
        verify(company).resolveUsers(SOURCE, List.of("bob@corp.test"));
    }

    @Test
    void pausingARuleNotSavedBeforeChecksEveryUser() {
        ArchiveRuleDto saved =
                service.save(1L, SOURCE, Connector.ZOOM, paused(body("", List.of("VIDEO"), List.of("u1"), 24)));

        verify(company).resolveUsers(SOURCE, List.of("u1"));
        assertThat(saved.users()).containsExactly(new ArchiveRuleDto.User("u1", "u1@corp.test"));
    }

    @Test
    void aPausedSaveFindsAKeptUserByEmailInAnyCase() {
        ArchiveRule existing = existingWithWatermark();
        existing.setSourceUserIds("zoom-ann");
        existing.setSourceUserEmails("ann@corp.test");

        ArchiveRuleDto saved = service.save(
                1L, SOURCE, Connector.ZOOM, paused(body("", List.of("VIDEO"), List.of("ANN@Corp.Test"), 24)));

        assertThat(saved.users()).containsExactly(new ArchiveRuleDto.User("zoom-ann", "ann@corp.test"));
        verify(company, never()).resolveUsers(any(), any());
    }

    @Test
    void reEnablingARuleWhoseUserIsGoneIsRefused() {
        ArchiveRule existing = existingWithWatermark();
        existing.setEnabled(false);
        existing.setSourceUserIds("zoom-ann");
        existing.setSourceUserEmails("ann@corp.test");
        doesNotKnow("zoom-ann");

        assertBadRequest(
                () -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("zoom-ann"), 24)));
        assertThat(existing.isEnabled()).isFalse();
        verify(rules, never()).save(any());
    }

    private static ArchiveRuleDto paused(ArchiveRuleDto b) {
        return new ArchiveRuleDto(
                b.destinationConnectionId(),
                b.destinationBucket(),
                b.destinationPrefix(),
                b.kinds(),
                b.userIds(),
                b.afterCopy(),
                b.trashAfterDays(),
                b.intervalHours(),
                b.archiveFrom(),
                false,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null);
    }

    private void knows(String entry, String id, String email) {
        known.put(entry, new SourceUser(id, email));
    }

    private void doesNotKnow(String entry) {
        known.put(entry, null);
    }

    /** As the provider answers: any user it was not told about is known by an id equal to its entry. */
    private SourceUser resolve(String entry) {
        SourceUser user = known.containsKey(entry) ? known.get(entry) : new SourceUser(entry, entry + "@corp.test");
        if (user == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Zoom has no user " + entry);
        }
        return user;
    }

    @Test
    void invalidRulesAreRefused() {
        assertBadRequest(() -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of(), null, 24)));
        assertBadRequest(() -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("MOVIES"), null, 24)));
        assertBadRequest(() -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), null, 2)));
        assertBadRequest(() -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of(), 24)));
        assertBadRequest(
                () -> service.save(1L, SOURCE, Connector.ZOOM, body("x".repeat(1024), List.of("VIDEO"), null, 24)));
        verify(rules, never()).save(any());
    }

    @Test
    void anAzureConnectionCanBeTheDestination() {
        toAzure();

        ArchiveRuleDto saved = service.save(1L, SOURCE, Connector.ZOOM, body("zoom", List.of("VIDEO"), null, 24));

        assertThat(saved.destinationConnectionId()).isEqualTo(DESTINATION);
        assertThat(saved.destinationPrefix()).isEqualTo("zoom/");
    }

    /** A URL drops such a segment, so every copy would fail. */
    @Test
    void aFolderAzureCannotReachIsRefusedWhenTheRuleIsSaved() {
        for (String prefix : List.of("a/../b", "./zoom", "zoom/..", "a\\..\\b")) {
            toAzure();
            assertBadRequest(() -> service.save(1L, SOURCE, Connector.ZOOM, body(prefix, List.of("VIDEO"), null, 24)));
        }
        verify(rules, never()).save(any());
    }

    private void toAzure() {
        S3ConnectionEntity azure = new S3ConnectionEntity();
        azure.setId(DESTINATION);
        azure.setConnector(Connector.AZURE);
        when(connections.getConnection(1L, DESTINATION)).thenReturn(azure);
    }

    @Test
    void theDestinationMustBeAnOwnedS3OrAzureConnection() {
        S3ConnectionEntity github = new S3ConnectionEntity();
        github.setConnector(Connector.GITHUB);
        when(connections.getConnection(1L, DESTINATION)).thenReturn(github);
        assertBadRequest(() -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), null, 24)));

        when(connections.getConnection(1L, DESTINATION)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));
        assertBadRequest(() -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), null, 24)));
    }

    @Test
    void anEditKeepsTheScheduleUnlessTheIntervalBringsItSooner() {
        ArchiveRule existing = new ArchiveRule();
        existing.setId(UUID.randomUUID());
        existing.setUserId(1L);
        existing.setSourceConnectionId(SOURCE);
        existing.setLastRunAt(NOW.minusSeconds(3600));
        existing.setNextRunAt(NOW.plusSeconds(6 * 24 * 3600));
        existing.setIntervalHours(168);
        existing.setArchiveFrom(LocalDate.parse("2026-10-01"));
        when(rules.findBySourceConnectionIdAndUserId(SOURCE, 1L)).thenReturn(Optional.of(existing));

        ArchiveRuleDto saved = service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), null, 6));

        assertThat(saved.nextRunAt()).isEqualTo(NOW.plusSeconds(5 * 3600).toString());
    }

    private ArchiveRule existingWithWatermark() {
        ArchiveRule existing = new ArchiveRule();
        existing.setId(UUID.randomUUID());
        existing.setUserId(1L);
        existing.setSourceConnectionId(SOURCE);
        existing.setIntervalHours(24);
        existing.setArchiveFrom(LocalDate.parse("2026-10-01"));
        existing.setKinds("VIDEO");
        existing.setSourceUserIds(null);
        existing.setWatermark(LocalDate.parse("2026-10-30"));
        when(rules.findBySourceConnectionIdAndUserId(SOURCE, 1L)).thenReturn(Optional.of(existing));
        return existing;
    }

    @Test
    void anEditThatKeepsTheScopeKeepsTheWatermark() {
        ArchiveRule existing = existingWithWatermark();

        service.save(1L, SOURCE, Connector.ZOOM, body("other/", List.of("VIDEO"), null, 6));

        assertThat(existing.getWatermark()).isEqualTo(LocalDate.parse("2026-10-30"));
    }

    // Older recordings now in scope lie behind the watermark; only a fresh walk reaches them.
    @Test
    void anEditThatWidensTheScopeClearsTheWatermark() {
        ArchiveRule kinds = existingWithWatermark();
        service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO", "AUDIO"), null, 24));
        assertThat(kinds.getWatermark()).isNull();

        ArchiveRule users = existingWithWatermark();
        service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), List.of("u1"), 24));
        assertThat(users.getWatermark()).isNull();

        ArchiveRule from = existingWithWatermark();
        from.setArchiveFrom(LocalDate.parse("2026-10-15"));
        service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), null, 24));
        assertThat(from.getWatermark()).isNull();
    }

    @Test
    void permanentDeleteIsAChoiceAndAnythingElseIsRefused() {
        assertThat(service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), null, 24, "delete"))
                        .afterCopy())
                .isEqualTo("DELETE");
        assertBadRequest(() -> service.save(1L, SOURCE, Connector.ZOOM, body("", List.of("VIDEO"), null, 24, "PURGE")));
    }

    @Test
    void copiedCountsTrashedAndDeletedItemsToo() {
        ArchiveRule existing = existingWithWatermark();
        when(items.countByStatus(existing.getId()))
                .thenReturn(List.of(
                        new Object[] {ArchiveItem.COPIED, 3L},
                        new Object[] {ArchiveItem.TRASHED, 2L},
                        new Object[] {ArchiveItem.DELETED, 4L},
                        new Object[] {ArchiveItem.FAILED, 1L},
                        new Object[] {ArchiveItem.COPYING, 4L}));

        ArchiveRuleDto dto = service.get(1L, SOURCE, Connector.ZOOM);

        assertThat(dto.copied()).isEqualTo(9);
        assertThat(dto.trashed()).isEqualTo(2);
        assertThat(dto.deleted()).isEqualTo(4);
        assertThat(dto.failed()).isEqualTo(1);
    }

    @Test
    void noRuleIsNotFound() {
        assertThatThrownBy(() -> service.get(1L, SOURCE, Connector.ZOOM))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
    }
}
