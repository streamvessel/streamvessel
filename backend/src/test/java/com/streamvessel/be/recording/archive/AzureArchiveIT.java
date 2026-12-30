package com.streamvessel.be.recording.archive;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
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
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.streamvessel.be.service.storage.azure.AzureAccount;
import com.streamvessel.be.service.storage.azure.AzuriteSupport;
import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.SequenceInputStream;
import java.nio.charset.StandardCharsets;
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
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.Parameter;
import org.junit.jupiter.params.ParameterizedClass;
import org.junit.jupiter.params.provider.EnumSource;

/** The archive's copy into a real Azure container: parts, resume, and what a crash leaves. */
@ParameterizedClass
@EnumSource(AzureArchiveIT.SignIn.class)
class AzureArchiveIT {

    enum SignIn {
        ACCOUNT_KEY,
        ACCOUNT_SAS,
        CONTAINER_SAS
    }

    private static final int PART = 1024;
    private static final String KEY = "archive/2026/10/Weekly sync/Speaker view.mp4";
    private static final UUID SOURCE = UUID.randomUUID();
    private static final UUID DESTINATION = UUID.randomUUID();
    private static final UUID RULE = UUID.randomUUID();

    @Parameter
    SignIn signIn;

    private final ArchiveItemRepository items = mock(ArchiveItemRepository.class);
    private final ArchiveRuleRepository rules = mock(ArchiveRuleRepository.class);
    private final Map<String, ArchiveItem> stored = new HashMap<>();
    private final List<String> uploadIds = new ArrayList<>();
    private final FakeRecordings recordings = new FakeRecordings();
    private final S3ConnectionEntity connection = new S3ConnectionEntity();
    private S3ClientProvider clients;
    private StorageGateway gateway;
    private String container;
    private ArchiveRunner runner;

    @BeforeEach
    void newContainer() {
        container = "archive-" + UUID.randomUUID();
        ConnectionSecrets secrets = mock(ConnectionSecrets.class);
        clients = new S3ClientProvider(secrets, new StorageEndpointPolicy(true));
        gateway = clients.azureGateway(
                AzureAccount.of(AzuriteSupport.ACCOUNT, AzuriteSupport.ENDPOINT, AzuriteSupport.KEY));
        gateway.createBucket(container, null);

        connection.setId(DESTINATION);
        connection.setConnector(Connector.AZURE);
        connection.setAccessKey(AzuriteSupport.ACCOUNT);
        connection.setServiceEndpoint(AzuriteSupport.ENDPOINT);
        if (signIn == SignIn.CONTAINER_SAS) {
            connection.setBucketPath(container);
        }
        when(secrets.secretKeyOf(any()))
                .thenReturn(
                        switch (signIn) {
                            case ACCOUNT_KEY -> AzuriteSupport.KEY;
                            case ACCOUNT_SAS -> AzuriteSupport.accountSas();
                            case CONTAINER_SAS -> AzuriteSupport.containerSas(container);
                        });
        S3ConnectionService connections = mock(S3ConnectionService.class);
        when(connections.getConnection(1L, DESTINATION)).thenReturn(connection);

        OAuthConnectionToken grant = new OAuthConnectionToken();
        grant.setProvider("zoom");
        OAuthConnectionTokenRepository grants = mock(OAuthConnectionTokenRepository.class);
        when(grants.findById(SOURCE)).thenReturn(Optional.of(grant));
        when(rules.renewClaim(any(), any(), any())).thenReturn(1);
        when(items.findByRuleIdAndFileIdIn(eq(RULE), any()))
                .thenAnswer(call -> call.<Collection<String>>getArgument(1).stream()
                        .map(stored::get)
                        .filter(Objects::nonNull)
                        .toList());
        when(items.save(any())).thenAnswer(call -> {
            ArchiveItem item = call.getArgument(0);
            if (item.getUploadId() != null) {
                uploadIds.add(item.getUploadId());
            }
            stored.put(item.getFileId(), item);
            return item;
        });
        when(items.findTrashable(eq(RULE), any()))
                .thenAnswer(call -> stored.values().stream()
                        .filter(i -> ArchiveItem.COPIED.equals(i.getStatus()))
                        .toList());
        runner = new ArchiveRunner(
                new RecordingSources(List.of(recordings)),
                grants,
                new ArchiveDestinations(connections, clients, Clock.systemUTC()),
                items,
                rules,
                Clock.systemUTC());
        runner.partSize = PART;
        runner.pause = duration -> {};
    }

    @AfterEach
    void closeClients() {
        clients.shutdown();
    }

    private ArchiveRule rule(String afterCopy) {
        ArchiveRule rule = new ArchiveRule();
        rule.setId(RULE);
        rule.setUserId(1L);
        rule.setSourceConnectionId(SOURCE);
        rule.setDestinationConnectionId(DESTINATION);
        rule.setDestinationBucket(container);
        rule.setDestinationPrefix("archive/");
        rule.setKinds("VIDEO");
        rule.setAfterCopy(afterCopy);
        rule.setTrashAfterDays(0);
        rule.setIntervalHours(24);
        rule.setArchiveFrom(LocalDate.parse("2026-10-01"));
        rule.setEnabled(true);
        return rule;
    }

    private ArchiveRunner.Result run() {
        return runner.run(rule(ArchiveService.KEEP), "worker");
    }

    private byte[] archived() throws IOException {
        try (StoredObjectContent content = gateway.getObject(container, KEY)) {
            return content.content().readAllBytes();
        }
    }

    private void assertArchived(ArchiveRunner.Result result) throws IOException {
        assertThat(result.error()).isNull();
        assertThat(result.copied()).isEqualTo(1);
        assertThat(archived()).isEqualTo(recordings.content);
        assertThat(stored.get("v").getStatus()).isEqualTo(ArchiveItem.COPIED);
        assertThat(stored.get("v").getUploadId()).isNull();
    }

    private static byte[] bytes(int length) {
        byte[] bytes = new byte[length];
        new Random(length).nextBytes(bytes);
        return bytes;
    }

    @Test
    void aSmallFileIsWrittenWholeWithItsType() throws IOException {
        recordings.content = bytes(PART);

        assertArchived(run());

        ObjectMeta meta = gateway.getObjectMetadata(container, KEY);
        assertThat(meta.contentType()).isEqualTo("video/mp4");
    }

    @Test
    void aLargeFileGoesUpInPartsOfTheRealSizeWithItsType() throws IOException {
        runner.partSize = ArchiveRunner.PART_SIZE;
        recordings.content = bytes(2 * ArchiveRunner.PART_SIZE + 5);

        assertArchived(run());

        assertThat(gateway.getObjectMetadata(container, KEY).contentType()).isEqualTo("video/mp4");
        assertThat(recordings.ranges).containsExactly((String) null);
    }

    @Test
    void aFileAlreadyArchivedIsNotCopiedAgain() throws IOException {
        recordings.content = bytes(3 * PART);
        assertArchived(run());

        assertThat(run().copied()).isZero();

        assertThat(recordings.ranges).hasSize(1);
    }

    @Test
    void aDownloadCutShortResumesAfterThePartsAzureHolds() throws IOException {
        recordings.content = bytes(4 * PART + 7);
        recordings.cutAfter.add(2 * PART + 100);

        assertArchived(run());

        assertThat(recordings.ranges).containsExactly(null, "bytes=" + 2 * PART + "-");
    }

    @Test
    void theNextWorkerResumesWhatOneThatLostTheRuleLeft() throws IOException {
        recordings.content = bytes(4 * PART);
        when(rules.renewClaim(any(), any(), any())).thenReturn(1, 1, 0);
        assertThatThrownBy(this::run).isInstanceOf(ArchiveRunner.LostClaimException.class);
        assertThat(stored.get("v").getStatus()).isEqualTo(ArchiveItem.COPYING);
        assertThat(gateway.doesObjectExist(container, KEY)).isFalse();

        when(rules.renewClaim(any(), any(), any())).thenReturn(1);
        assertArchived(run());

        assertThat(recordings.ranges).containsExactly(null, "bytes=" + 3 * PART + "-");
    }

    /** Azure holds no record of an upload with no parts, and drops the parts of one after a week. */
    @Test
    void anUploadAzureHoldsNothingOfStartsAtTheFirstByte() throws IOException {
        recordings.content = bytes(3 * PART);
        when(rules.renewClaim(any(), any(), any())).thenReturn(1);
        recordings.refuseToOpen = true;
        assertThat(run().failed()).isEqualTo(1);
        String uploadId = stored.get("v").getUploadId();
        assertThat(uploadId).isNotNull().hasSizeLessThanOrEqualTo(1024);

        recordings.refuseToOpen = false;
        assertArchived(run());

        assertThat(recordings.ranges).containsOnlyNulls();
    }

    /** The commit landed and the worker died before it could note it. */
    @Test
    void aCrashRightAfterTheCommitCopiesTheFileAgainAndLeavesItWhole() throws IOException {
        recordings.content = bytes(3 * PART);
        run();
        stored.get("v").setStatus(ArchiveItem.COPYING);
        stored.get("v").setUploadId(uploadIds.getLast());

        assertArchived(run());

        assertThat(recordings.ranges).containsExactly((String) null, null);
    }

    /** Azure then drops the parts sent so far, and Azurite keeps them: either way the copy must end whole. */
    @Test
    void aBlobWrittenByAnotherToolMidUploadIsReplacedOnTheNextTry() throws IOException {
        recordings.content = bytes(4 * PART);
        when(rules.renewClaim(any(), any(), any())).thenReturn(1, 0);
        assertThatThrownBy(this::run).isInstanceOf(ArchiveRunner.LostClaimException.class);
        when(rules.renewClaim(any(), any(), any())).thenReturn(1);
        gateway.putObject(
                container,
                KEY,
                new ByteArrayInputStream("other".getBytes(StandardCharsets.UTF_8)),
                ObjectAttributes.ofContentType(null),
                5);

        assertArchived(run());
    }

    @Test
    void aDownloadOfTheWrongSizeLeavesNothingBehind() {
        for (int length : new int[] {PART, 3 * PART}) {
            stored.clear();
            recordings.content = bytes(length);
            recordings.extraBytes = 10;

            assertThat(run().failed()).isEqualTo(1);

            assertThat(stored.get("v").getError()).startsWith("Size mismatch");
            assertThat(stored.get("v").getUploadId()).isNull();
            assertThat(gateway.doesObjectExist(container, KEY)).isFalse();
        }
    }

    @Test
    void aRecordingIsDeletedAtTheProviderOnlyWhileAzureHoldsTheWholeCopy() {
        recordings.content = bytes(3 * PART);
        run();
        gateway.deleteObject(container, KEY);

        assertThat(runner.run(rule(ArchiveService.DELETE), "worker").failed()).isEqualTo(1);
        assertThat(recordings.deleted).isEmpty();

        stored.clear();
        assertThat(runner.run(rule(ArchiveService.DELETE), "worker").trashed()).isEqualTo(1);
        assertThat(recordings.deleted).containsExactly("v");
    }

    /** Azure's refusal must not carry the token, which the status shown to the user would repeat. */
    @Test
    void aRefusalNamesNoSecret() {
        recordings.content = bytes(PART);
        ArchiveRule rule = rule(ArchiveService.KEEP);
        rule.setDestinationBucket("no-such-container");

        ArchiveRunner.Result result = runner.run(rule, "worker");

        assertThat(result.copied()).isZero();
        String error = stored.get("v").getError();
        assertThat(error).isNotBlank().doesNotContain("sig=").doesNotContain(AzuriteSupport.KEY);
    }

    /** One recording of one video, whose download can be cut short or lie about its length. */
    private static final class FakeRecordings implements RecordingSource {

        private final List<String> ranges = new ArrayList<>();
        private final List<Integer> cutAfter = new ArrayList<>();
        private final List<String> deleted = new ArrayList<>();
        private byte[] content;
        private int extraBytes;
        private boolean refuseToOpen;

        @Override
        public RecordingDownload open(UUID connectionId, SourceRecording recording, SourceFile file, String range) {
            if (refuseToOpen) {
                throw StorageException.service("Refused", 400, "refused", null);
            }
            ranges.add(range);
            int from = range == null ? 0 : Integer.parseInt(range.replaceAll("\\D", ""));
            InputStream body = new ByteArrayInputStream(content, from, content.length - from);
            if (extraBytes > 0) {
                body = new SequenceInputStream(body, new ByteArrayInputStream(new byte[extraBytes]));
            }
            if (!cutAfter.isEmpty()) {
                body = new CutShort(body, cutAfter.removeFirst());
            }
            return new RecordingDownload(
                    range == null ? 200 : 206,
                    body,
                    "video/mp4",
                    -1,
                    range == null ? null : "bytes " + from + "-" + (content.length - 1) + "/" + content.length,
                    () -> {});
        }

        @Override
        public void walk(
                ArchiveRule rule, LocalDate from, LocalDate to, Instant notBefore, Consumer<SourceRecording> each) {
            SourceFile video =
                    new SourceFile("v", "Speaker view.mp4", "VIDEO", content.length, Instant.EPOCH, "video/mp4", null);
            each.accept(new SourceRecording(
                    "me",
                    "r",
                    LocalDate.parse("2026-10-20").atStartOfDay().toInstant(ZoneOffset.UTC),
                    "2026/10/",
                    "Weekly sync",
                    List.of(video)));
        }

        @Override
        public void delete(UUID connectionId, ArchiveItem item) {
            deleted.add(item.getFileId());
        }

        @Override
        public void trash(UUID connectionId, ArchiveItem item) {
            throw new UnsupportedOperationException();
        }

        @Override
        public long size(UUID connectionId, SourceRecording recording, SourceFile file) {
            return content.length;
        }

        @Override
        public Connector connector() {
            return Connector.ZOOM;
        }

        @Override
        public String displayName() {
            return "Zoom";
        }

        @Override
        public boolean configured() {
            return true;
        }

        @Override
        public Set<String> kinds() {
            return Set.of("VIDEO");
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
            return false;
        }

        @Override
        public boolean trashesWholeRecordings() {
            return false;
        }

        @Override
        public boolean isTransient(Throwable failure) {
            return false;
        }
    }

    private static final class CutShort extends FilterInputStream {
        private int left;

        CutShort(InputStream in, int left) {
            super(in);
            this.left = left;
        }

        @Override
        public int read() throws IOException {
            return left-- > 0 ? super.read() : -1;
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws IOException {
            if (left <= 0) {
                return -1;
            }
            int read = super.read(buffer, offset, Math.min(length, left));
            left -= read;
            return read;
        }
    }
}
