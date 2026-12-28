package com.streamvessel.be.recording.archive;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.RecordingDownload;
import com.streamvessel.be.recording.RecordingSource;
import com.streamvessel.be.recording.RecordingSources;
import com.streamvessel.be.recording.SourceFile;
import com.streamvessel.be.recording.SourceRecording;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.UploadedPart;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * A source that trashes whole recordings (Webex): the runner moves a recording only once every file
 * of it the rule handled is copied and verified, and then marks them all trashed with one call.
 */
class WholeRecordingTrashTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final Instant START = Instant.parse("2026-10-20T12:00:00Z");
    private static final UUID SOURCE = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final UUID RULE = UUID.fromString("99999999-2222-3333-4444-555555555555");

    private final ArchiveItemRepository items = mock(ArchiveItemRepository.class);
    private final ArchiveRuleRepository rules = mock(ArchiveRuleRepository.class);
    private final ArchiveDestinations destinations = mock(ArchiveDestinations.class);
    private final OAuthConnectionTokenRepository tokens = mock(OAuthConnectionTokenRepository.class);
    private final Map<String, ArchiveItem> stored = new HashMap<>();
    private final Map<String, Long> objects = new HashMap<>();
    private final FakeSource source = new FakeSource();
    private ArchiveRunner runner;

    @BeforeEach
    void setUp() {
        runner = new ArchiveRunner(
                new RecordingSources(List.of(source)),
                tokens,
                destinations,
                items,
                rules,
                Clock.fixed(NOW, ZoneOffset.UTC));
        OAuthConnectionToken grant = new OAuthConnectionToken();
        grant.setProvider("webex");
        when(tokens.findById(SOURCE)).thenReturn(Optional.of(grant));
        when(destinations.open(any(), any(), any())).thenReturn(new MapDestination());
        when(rules.renewClaim(any(), any(), any())).thenReturn(1);
        when(items.findByRuleIdAndFileIdIn(eq(RULE), any()))
                .thenAnswer(call -> call.<Collection<String>>getArgument(1).stream()
                        .map(stored::get)
                        .filter(Objects::nonNull)
                        .toList());
        when(items.save(any())).thenAnswer(call -> {
            ArchiveItem item = call.getArgument(0);
            stored.put(item.getFileId(), item);
            return item;
        });
        when(items.findTrashable(eq(RULE), any()))
                .thenAnswer(call -> stored.values().stream()
                        .filter(i -> ArchiveItem.COPIED.equals(i.getStatus()))
                        .toList());
        when(items.findByRuleIdAndRecordingId(eq(RULE), any()))
                .thenAnswer(call -> stored.values().stream()
                        .filter(i -> i.getRecordingId().equals(call.getArgument(1)))
                        .toList());
    }

    private static ArchiveRule rule() {
        ArchiveRule rule = new ArchiveRule();
        rule.setId(RULE);
        rule.setUserId(1L);
        rule.setSourceConnectionId(SOURCE);
        rule.setDestinationConnectionId(UUID.randomUUID());
        rule.setDestinationBucket("bucket");
        rule.setDestinationPrefix("");
        rule.setKinds("VIDEO,TRANSCRIPT");
        rule.setAfterCopy(ArchiveService.TRASH);
        rule.setTrashAfterDays(0);
        rule.setIntervalHours(24);
        rule.setArchiveFrom(LocalDate.parse("2026-10-01"));
        rule.setEnabled(true);
        return rule;
    }

    @Test
    void aRecordingIsTrashedOnceWithEveryCopiedFile() {
        ArchiveRunner.Result result = runner.run(rule(), "worker");

        assertThat(result.copied()).isEqualTo(2);
        assertThat(source.trashed).containsExactly("r1");
        assertThat(stored.values()).allSatisfy(i -> assertThat(i.getStatus()).isEqualTo(ArchiveItem.TRASHED));
        assertThat(stored.get("r1/transcript").getSize()).isEqualTo(5);
        assertThat(objects).containsKeys("2026/10/Weekly sync/Recording.mp4", "2026/10/Weekly sync/Transcript.vtt");
    }

    @Test
    void aFailedFileHoldsTheWholeRecordingBack() {
        source.failTranscript = true;

        ArchiveRunner.Result result = runner.run(rule(), "worker");

        assertThat(result.failed()).isEqualTo(1);
        assertThat(source.trashed).isEmpty();
        assertThat(stored.get("r1/video").getStatus()).isEqualTo(ArchiveItem.COPIED);
    }

    @Test
    void aCopyThatDoesNotVerifyHoldsTheWholeRecordingBack() {
        runner.run(withKeep(rule()), "worker");
        objects.put("2026/10/Weekly sync/Transcript.vtt", 1L);

        runner.run(rule(), "worker");

        assertThat(source.trashed).isEmpty();
        assertThat(stored.get("r1/transcript").getError()).contains("Not moved to Webex trash");
        assertThat(stored.values()).allSatisfy(i -> assertThat(i.getStatus()).isEqualTo(ArchiveItem.COPIED));
    }

    @Test
    void aRuleThatCopiesSomeKindsNeverTrashesTheRecording() {
        ArchiveRule rule = rule();
        rule.setKinds("VIDEO");

        ArchiveRunner.Result result = runner.run(rule, "worker");

        assertThat(result.copied()).isEqualTo(1);
        assertThat(source.trashed).isEmpty();
        assertThat(stored.get("r1/video").getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(stored.get("r1/video").getError()).contains("r1/transcript");
    }

    @Test
    void aFileThatAppearsAfterTheCopyKeepsTheRecording() {
        source.offered = Set.of("video");
        runner.run(withKeep(rule()), "worker");
        source.offered = Set.of("video", "transcript");

        runner.run(rule(), "worker");

        assertThat(source.trashed).isEmpty();
        assertThat(stored.get("r1/video").getError()).contains("which this rule does not copy");
    }

    @Test
    void aSettledRecordingIsNotAskedForItsDetailsAgain() {
        runner.run(withKeep(rule()), "worker");
        int before = source.detailsCalls;

        runner.run(withKeep(rule()), "worker");

        assertThat(before).isEqualTo(1);
        assertThat(source.detailsCalls).isEqualTo(1);
    }

    @Test
    void aRecordingAlreadyGoneCountsAsTrashed() {
        runner.run(withKeep(rule()), "worker");
        source.gone = true;

        runner.run(rule(), "worker");

        assertThat(source.trashed).isEmpty();
        assertThat(stored.values()).allSatisfy(i -> assertThat(i.getStatus()).isEqualTo(ArchiveItem.TRASHED));
    }

    @Test
    void aDeleteRuleDeletesTheRecordingOnceAndMarksEveryFileDeleted() {
        runner.run(withDelete(rule()), "worker");

        assertThat(source.deleted).containsExactly("r1");
        assertThat(source.trashed).isEmpty();
        assertThat(stored.values()).allSatisfy(i -> assertThat(i.getStatus()).isEqualTo(ArchiveItem.DELETED));
    }

    @Test
    void aDeleteRuleStillDeletesARecordingThatAnswersAsGone() {
        runner.run(withKeep(rule()), "worker");
        source.gone = true;

        runner.run(withDelete(rule()), "worker");

        assertThat(source.deleted).containsExactly("r1");
        assertThat(stored.values()).allSatisfy(i -> assertThat(i.getStatus()).isEqualTo(ArchiveItem.DELETED));
    }

    private static ArchiveRule withDelete(ArchiveRule rule) {
        rule.setAfterCopy(ArchiveService.DELETE);
        return rule;
    }

    private static ArchiveRule withKeep(ArchiveRule rule) {
        rule.setAfterCopy(ArchiveService.KEEP);
        return rule;
    }

    private final class FakeSource implements RecordingSource {
        final List<String> trashed = new ArrayList<>();
        final List<String> deleted = new ArrayList<>();
        boolean failTranscript;
        boolean gone;
        int detailsCalls;
        Set<String> offered = Set.of("video", "transcript");

        @Override
        public boolean configured() {
            return true;
        }

        @Override
        public SourceRecording details(UUID connectionId, SourceRecording listed) {
            detailsCalls++;
            List<SourceFile> files = new ArrayList<>();
            if (offered.contains("video")) {
                files.add(new SourceFile("r1/video", "Recording.mp4", "VIDEO", 10, START, "video/mp4", "video"));
            }
            if (offered.contains("transcript")) {
                files.add(new SourceFile(
                        "r1/transcript", "Transcript.vtt", "TRANSCRIPT", -1, START, "text/vtt", "transcript"));
            }
            return new SourceRecording(
                    listed.userId(), listed.id(), START, listed.parent(), listed.folderName(), files, true, NOW);
        }

        @Override
        public Optional<Set<String>> currentFileIds(UUID connectionId, ArchiveItem item) {
            if (gone) {
                return Optional.empty();
            }
            Set<String> ids = new java.util.TreeSet<>();
            offered.forEach(word -> ids.add("r1/" + word));
            return Optional.of(ids);
        }

        @Override
        public Connector connector() {
            return Connector.WEBEX;
        }

        @Override
        public String displayName() {
            return "Webex";
        }

        @Override
        public Set<String> kinds() {
            return Set.of("VIDEO", "AUDIO", "TRANSCRIPT");
        }

        @Override
        public boolean personal(UUID connectionId) {
            return true;
        }

        @Override
        public boolean offered(UUID connectionId) {
            return true;
        }

        @Override
        public boolean offersCompanies() {
            return true;
        }

        @Override
        public void walk(
                ArchiveRule rule, LocalDate from, LocalDate to, Instant notBefore, Consumer<SourceRecording> each) {
            each.accept(new SourceRecording(
                    "me",
                    "r1",
                    START,
                    "2026/10/",
                    "Weekly sync",
                    List.of(new SourceFile("r1/video", "Recording.mp4", "VIDEO", 10, START, "video/mp4", null)),
                    false,
                    null));
        }

        @Override
        public long size(UUID connectionId, SourceRecording recording, SourceFile file) {
            return 5;
        }

        @Override
        public RecordingDownload open(UUID connectionId, SourceRecording recording, SourceFile file, String range) {
            if (failTranscript && file.locator().equals("transcript")) {
                throw new IllegalStateException("Webex no longer offers it");
            }
            byte[] bytes = new byte[(int) (file.id().endsWith("video") ? 10 : 5)];
            return new RecordingDownload(200, new ByteArrayInputStream(bytes), null, bytes.length, null, () -> {});
        }

        @Override
        public boolean trashesWholeRecordings() {
            return true;
        }

        @Override
        public void trash(UUID connectionId, ArchiveItem item) {
            trashed.add(item.getRecordingId());
        }

        @Override
        public void delete(UUID connectionId, ArchiveItem item) {
            deleted.add(item.getRecordingId());
        }

        @Override
        public boolean isTransient(Throwable failure) {
            return false;
        }
    }

    private final class MapDestination implements ArchiveDestination {

        @Override
        public void put(String key, InputStream content, long length, String contentType) {
            try {
                objects.put(key, (long) content.readNBytes((int) length).length);
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
        }

        @Override
        public OptionalLong sizeOf(String key) {
            Long size = objects.get(key);
            return size == null ? OptionalLong.empty() : OptionalLong.of(size);
        }

        @Override
        public void delete(String key) {
            objects.remove(key);
        }

        @Override
        public String startUpload(String key, String contentType) {
            throw new UnsupportedOperationException();
        }

        @Override
        public String uploadPart(String key, String uploadId, int partNumber, byte[] bytes) {
            throw new UnsupportedOperationException();
        }

        @Override
        public Optional<List<UploadedPart>> uploadedParts(String key, String uploadId) {
            return Optional.empty();
        }

        @Override
        public void completeUpload(String key, String uploadId, List<MultipartPart> parts) {
            throw new UnsupportedOperationException();
        }

        @Override
        public void abortUpload(String key, String uploadId) {}
    }
}
