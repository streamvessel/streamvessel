package com.streamvessel.be.service.storage.azure;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.assertj.core.api.InstanceOfAssertFactories.type;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.controller.advice.StorageExceptionAdvice;
import com.streamvessel.be.controller.dto.UndeleteRequest;
import com.streamvessel.be.controller.dto.UndeleteResultDto;
import com.streamvessel.be.controller.dto.VersionRestoreRequest;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.WriteConflictException;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.storage.DeleteMarkerNotLatestException;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.FileOperationDeniedException;
import com.streamvessel.be.service.storage.GuardedHttp;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.streamvessel.be.service.versioning.ObjectVersionService;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.Parameter;
import org.junit.jupiter.params.ParameterizedClass;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import software.amazon.awssdk.http.SdkHttpClient;

/** Azurite takes no SAS for one version, so what an account key signs is checked in {@link AzureSignaturesTest}. */
@ParameterizedClass(name = "account key: {0}")
@ValueSource(booleans = {true, false})
class AzureVersionHistoryIT {

    private static final String ALL_PERMISSIONS = "rwdlacupx";
    private static final UUID CONNECTION_ID = UUID.randomUUID();
    private static final String FRONT_END = "https://files.example.test";
    private static final SdkHttpClient HTTP =
            GuardedHttp.clientBuilder(new StorageEndpointPolicy(true)).build();

    @Parameter
    boolean withKey;

    private final AzureRelayLinks links = new AzureRelayLinks(new EncryptorService("password", 10), FRONT_END, "/be");
    private final ObjectVersionService service =
            new ObjectVersionService(mock(S3Service.class), mock(ConnectionActivityRecorder.class));
    private String container;
    private AzureStorageGateway gateway;

    @BeforeEach
    void newContainer() {
        gateway = versioned(withKey ? AzuriteSupport.KEY : sasWith(ALL_PERMISSIONS));
        container = "c" + UUID.randomUUID();
        gateway.createBucket(container, "ignored");
    }

    private static String sasWith(String permissions) {
        return AzuriteSupport.accountSas(AzuriteSupport.VERSIONED_ACCOUNT, permissions);
    }

    private static AzureBlobClient client(String accountName, String endpoint, String secret) {
        return new AzureBlobClient(
                AzureAccount.of(accountName, endpoint, secret),
                HTTP,
                Duration.ofSeconds(30),
                Duration.ofSeconds(60),
                Clock.systemUTC());
    }

    private AzureStorageGateway versioned(String secret) {
        return on(client(AzuriteSupport.VERSIONED_ACCOUNT, AzuriteSupport.VERSIONED_ENDPOINT, secret));
    }

    private AzureStorageGateway on(AzureBlobClient client) {
        return new AzureStorageGateway(client, links.linksFor(CONNECTION_ID, client.account()));
    }

    /** @return the version written */
    private String write(String key, String text) {
        return write(key, text, ObjectAttributes.NONE);
    }

    private String write(String key, String text, ObjectAttributes attributes) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        gateway.putObject(container, key, new ByteArrayInputStream(bytes), attributes, bytes.length, null);
        // Azurite dates versions to the millisecond, and two of one blob must differ.
        AzureBlobClient.pause(3);
        return gateway.getObjectMetadata(container, key).versionId();
    }

    private static String text(StoredObjectContent content) throws IOException {
        try (content) {
            return new String(content.content().readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private List<ObjectVersion> history(String key) {
        return gateway.listKeyVersionsPage(container, key, 1000, null, null).versions();
    }

    private static StorageException refused(ThrowingCallable call) {
        return assertThatThrownBy(call)
                .asInstanceOf(type(StorageException.class))
                .actual();
    }

    @Test
    void aFilesHistoryIsNewestFirstAndItsOwn() {
        String first = write("a.txt", "one");
        String second = write("a.txt", "three");
        write("a.txt.bak", "another file");

        assertThat(history("a.txt"))
                .extracting(
                        ObjectVersion::versionId,
                        ObjectVersion::latest,
                        ObjectVersion::deleteMarker,
                        ObjectVersion::size)
                .containsExactly(tuple(second, true, false, 5L), tuple(first, false, false, 3L));
        assertThat(history("a.txt")).allSatisfy(version -> {
            assertThat(version.lastModified()).isNotNull();
            assertThat(version.eTag()).startsWith("\"");
        });
    }

    @Test
    void aHistoryIsReadAPageAtATimeFromTheNewest() {
        List<String> written = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            written.addFirst(write("a.txt", "v" + i));
        }

        List<String> read = new ArrayList<>();
        ObjectVersionPage page = gateway.listKeyVersionsPage(container, "a.txt", 2, null, null);
        read.addAll(ids(page));
        while (page.nextKeyMarker() != null) {
            page = gateway.listKeyVersionsPage(container, "a.txt", 2, page.nextKeyMarker(), page.nextVersionIdMarker());
            read.addAll(ids(page));
        }

        assertThat(read).isEqualTo(written);
    }

    private static List<String> ids(ObjectVersionPage page) {
        return page.versions().stream().map(ObjectVersion::versionId).toList();
    }

    @Test
    void aVersionIsReadAsItWasWritten() throws Exception {
        String first = write(
                "a.txt", "one", new ObjectAttributes("text/csv", null, null, null, null, Map.of("owner", "Zoë"), null));
        write("a.txt", "two");

        assertThat(text(gateway.getObjectVersion(container, "a.txt", first))).isEqualTo("one");
        assertThat(gateway.getObjectVersionMetadata(container, "a.txt", first)).satisfies(version -> {
            assertThat(version.contentType()).isEqualTo("text/csv");
            assertThat(version.userMetadata()).containsEntry("owner", "Zoë");
            assertThat(version.versionId()).isEqualTo(first);
        });
        assertThat(refused(() -> gateway.getObjectVersion(container, "a.txt", "2020-01-01T00:00:00.0000000Z"))
                        .getStatusCode())
                .isEqualTo(404);
        assertThat(refused(() -> gateway.getObjectVersion(container, "a.txt", "&comp=list"))
                        .getStatusCode())
                .isEqualTo(400);
    }

    @Test
    void theNullVersionIsNeverAnyOther() {
        write("a.txt", "one");

        assertThat(refused(() -> gateway.getObjectVersion(container, "a.txt", "null"))
                        .getStatusCode())
                .isEqualTo(404);
    }

    @Test
    void aRestoreCopiesTheVersionOnTopAndCanBeUndone() throws Exception {
        String first = write(
                "a.txt", "one", new ObjectAttributes("text/csv", null, null, null, null, Map.of("owner", "Zoë"), null));
        String second = write("a.txt", "two");
        String eTag = gateway.getObjectMetadata(container, "a.txt").eTag();

        var restored =
                service.restore(gateway, null, container, new VersionRestoreRequest("a.txt", first, second, eTag));

        assertThat(text(gateway.getObject(container, "a.txt"))).isEqualTo("one");
        assertThat(gateway.getObjectMetadata(container, "a.txt")).satisfies(current -> {
            assertThat(current.contentType()).isEqualTo("text/csv");
            assertThat(current.userMetadata()).containsEntry("owner", "Zoë");
            assertThat(current.versionId()).isEqualTo(restored.versionId());
        });
        assertThat(restored.replacedVersionId()).isEqualTo(second);
        assertThat(ids(gateway.listKeyVersionsPage(container, "a.txt", 10, null, null)))
                .containsExactly(restored.versionId(), second, first);
    }

    @Test
    void aRestoreOverAFileChangedSinceIsRefused() throws Exception {
        String first = write("a.txt", "one");
        String second = write("a.txt", "two");
        String eTag = gateway.getObjectMetadata(container, "a.txt").eTag();
        write("a.txt", "three");

        assertThatThrownBy(() -> service.restore(
                        gateway, null, container, new VersionRestoreRequest("a.txt", first, second, null)))
                .isInstanceOf(WriteConflictException.class);
        assertThatThrownBy(() -> service.restore(
                        gateway, null, container, new VersionRestoreRequest("a.txt", first, null, eTag)))
                .isInstanceOf(WriteConflictException.class);
        assertThat(text(gateway.getObject(container, "a.txt"))).isEqualTo("three");
    }

    /** Naming a storage class on a copy in place changes the tier of the current blob, and copies nothing. */
    @Test
    void aVersionWithATierOfItsOwnIsCopiedToo() throws Exception {
        String first = write("a.txt", "one", new ObjectAttributes(null, null, null, null, null, null, "Cool"));
        write("a.txt", "two");

        service.restore(gateway, null, container, new VersionRestoreRequest("a.txt", first, null, null));

        assertThat(text(gateway.getObject(container, "a.txt"))).isEqualTo("one");
        assertThat(gateway.getObjectMetadata(container, "a.txt").storageClass()).isEqualTo("Cool");
    }

    @Test
    void aDeletedFileShowsItsDeletionAndComesBack() throws Exception {
        String first = write("a.txt", "one");
        String second = write("a.txt", "two");
        gateway.deleteObject(container, "a.txt");

        List<ObjectVersion> deleted = history("a.txt");
        assertThat(deleted)
                .extracting(ObjectVersion::latest, ObjectVersion::deleteMarker)
                .containsExactly(tuple(true, true), tuple(false, false), tuple(false, false));
        assertThat(deleted).extracting(ObjectVersion::versionId).endsWith(second, first);

        UndeleteResultDto undeleted = service.undelete(
                gateway, null, container, new UndeleteRequest(List.of("a.txt", "never.txt"), null, null));

        assertThat(undeleted.restored()).containsExactly("a.txt");
        assertThat(undeleted.nothingToRestore()).containsExactly("never.txt");
        assertThat(text(gateway.getObject(container, "a.txt"))).isEqualTo("two");
        assertThat(service.undelete(gateway, null, container, new UndeleteRequest(List.of("a.txt"), null, null))
                        .notDeleted())
                .containsExactly("a.txt");
    }

    @Test
    void anUndeleteNeverReplacesAFileWrittenSince() throws Exception {
        write("a.txt", "one");
        gateway.deleteObject(container, "a.txt");
        String deletion = history("a.txt").getFirst().versionId();
        write("a.txt", "new");

        assertThatThrownBy(() -> gateway.removeDeleteMarker(container, "a.txt", deletion))
                .isInstanceOf(DeleteMarkerNotLatestException.class);
        assertThat(text(gateway.getObject(container, "a.txt"))).isEqualTo("new");
    }

    @Test
    void aDeletedFileIsRestoredFromAListReadBeforeItsNewestVersionWent() throws Exception {
        write("a.txt", "one");
        write("a.txt", "two");
        gateway.deleteObject(container, "a.txt");
        List<ObjectVersion> shown = history("a.txt");
        gateway.deleteObjectVersion(container, "a.txt", shown.get(1).versionId(), FileOperation.all());

        service.restore(
                gateway,
                null,
                container,
                new VersionRestoreRequest(
                        "a.txt", shown.get(2).versionId(), shown.getFirst().versionId(), null));

        assertThat(text(gateway.getObject(container, "a.txt"))).isEqualTo("one");
    }

    /** Every file has two versions, so a page ends inside one file's versions or right after them. */
    @Test
    void aFoldersHistoryNamesEveryFileOnceWhereverAPageEnds() {
        for (String key : List.of("d/a.txt", "d/b.txt", "d/c.txt", "d/sub/x.txt", "e.txt")) {
            write(key, "one");
            write(key, "two");
        }
        gateway.deleteObject(container, "d/a.txt");
        gateway.deleteObject(container, "d/c.txt");
        gateway.deleteObject(container, "d/sub/x.txt");

        for (int limit = 1; limit <= 7; limit++) {
            List<String> live = new ArrayList<>();
            List<String> deleted = new ArrayList<>();
            List<String> folders = new ArrayList<>();
            ObjectVersionPage page = null;
            do {
                page = gateway.listVersionsPage(
                        container, "d/", "/", limit, page == null ? null : page.nextKeyMarker(), null);
                page.versions().stream()
                        .filter(ObjectVersion::latest)
                        .forEach(entry -> (entry.deleteMarker() ? deleted : live).add(entry.key()));
                folders.addAll(page.commonPrefixes());
                assertThat(page.nextVersionIdMarker()).isNull();
            } while (page.nextKeyMarker() != null);

            assertThat(live).as("limit %d", limit).containsExactly("d/b.txt");
            assertThat(deleted).as("limit %d", limit).containsExactly("d/a.txt", "d/c.txt");
            assertThat(folders).as("limit %d", limit).containsOnly("d/sub/");
        }
        assertThat(gateway.listVersionsPage(container, "d/", "/", 1000, null, null)
                        .versions())
                .filteredOn(entry -> entry.key().equals("d/a.txt"))
                .extracting(ObjectVersion::deleteMarker, ObjectVersion::size)
                .containsExactly(tuple(true, null), tuple(false, 3L));
        assertThat(refused(() -> gateway.listVersionsPage(container, "d/", "/", 10, "made up", null))
                        .getStatusCode())
                .isEqualTo(400);
    }

    @Test
    void aFolderOfDeletedFilesComesBack() {
        List<String> keys = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            keys.add("d/" + i + "/x.txt");
            write(keys.getLast(), "one");
        }
        write("d/kept.txt", "kept");
        gateway.bulkDelete(container, keys);

        List<String> restored = new ArrayList<>();
        String marker = null;
        do {
            UndeleteResultDto page =
                    service.undelete(gateway, null, container, new UndeleteRequest(null, "d/", marker));
            restored.addAll(page.restored());
            marker = page.nextKeyMarker();
        } while (marker != null);

        assertThat(restored).containsExactlyElementsOf(keys);
        assertThat(gateway.listKeys(container, "d/")).containsAll(keys);
    }

    @Test
    void onlyAnOldVersionIsDeletedForGood() throws Exception {
        String first = write("a.txt", "one");
        String second = write("a.txt", "two");

        assertThat(refused(() -> gateway.deleteObjectVersion(container, "a.txt", second, FileOperation.all()))
                        .getStatusCode())
                .isEqualTo(409);
        assertThat(refused(() -> gateway.deleteObjectVersion(container, "a.txt", "null", FileOperation.all()))
                        .getStatusCode())
                .isEqualTo(409);
        assertThatThrownBy(
                        () -> gateway.deleteObjectVersion(container, "a.txt", first, EnumSet.of(FileOperation.HISTORY)))
                .isInstanceOf(FileOperationDeniedException.class);

        gateway.deleteObjectVersion(container, "a.txt", first, EnumSet.of(FileOperation.HISTORY, FileOperation.PURGE));

        assertThat(ids(gateway.listKeyVersionsPage(container, "a.txt", 10, null, null)))
                .containsExactly(second);
        assertThat(text(gateway.getObject(container, "a.txt"))).isEqualTo("two");
        // Gone already is done, as on S3.
        gateway.deleteObjectVersion(container, "a.txt", first, FileOperation.all());
    }

    @Test
    void aTokenWithoutTheDeleteVersionPermissionSaysSo() {
        AzureStorageGateway limited = versioned(sasWith("rwdlacup"));

        StorageException refusal = refused(() -> limited.requireMayPurge(container, "a.txt"));

        assertThat(refusal.getStatusCode()).isEqualTo(403);
        assertThat(refusal.getMessage()).contains("Delete version");
        gateway.requireMayPurge(container, "a.txt");
    }

    @Test
    void anUploadInPartsAnswersTheVersionItMade() {
        String upload = gateway.createMultipartUpload(container, "big.bin", ObjectAttributes.NONE);
        String part = gateway.uploadPart(container, "big.bin", upload, 1, new byte[] {1, 2, 3});

        assertThat(gateway.completeMultipartUpload(container, "big.bin", upload, List.of(new MultipartPart(1, part)))
                        .versionId())
                .isEqualTo(gateway.getObjectMetadata(container, "big.bin").versionId());
    }

    @Test
    void theOwnersGatewayHoldsTheWholeHistory() {
        assertThat(gateway.historyAt(container, "a.txt")).isEqualTo(HistoryAccess.PURGE);
        assertThat(gateway.getBucketVersioning(container)).isEqualTo(BucketVersioning.NOT_REPORTED);
    }

    @Test
    void aFileWithNoVersionIdIsOpenedThroughTheRelay() {
        write("a.txt", "one");

        assertThat(gateway.presignGetVersion(container, "a.txt", "null", 5, null, null))
                .startsWith(FRONT_END + "/be" + AzureRelayLinks.PATH);
    }

    @Test
    void anAccountThatNeverKeptVersionsShowsTheFileAlone() throws Exception {
        AzureStorageGateway plain = on(client(
                AzuriteSupport.ACCOUNT,
                AzuriteSupport.ENDPOINT,
                withKey ? AzuriteSupport.KEY : AzuriteSupport.accountSas()));
        plain.createBucket(container, "ignored");
        plain.putObject(container, "a.txt", new ByteArrayInputStream(new byte[] {'x'}), ObjectAttributes.NONE, 1, null);

        assertThat(plain.listKeyVersionsPage(container, "a.txt", 10, null, null).versions())
                .extracting(ObjectVersion::versionId, ObjectVersion::latest, ObjectVersion::deleteMarker)
                .containsExactly(tuple("null", true, false));
        assertThat(text(plain.getObjectVersion(container, "a.txt", "null"))).isEqualTo("x");
        plain.deleteObject(container, "a.txt");
        assertThat(plain.listKeyVersionsPage(container, "a.txt", 10, null, null).versions())
                .isEmpty();
    }

    @Test
    void aRelayedLinkOpensThatVersionOfThatBlobAlone() throws Exception {
        if (withKey) {
            return; // signs its own links: AzureSignaturesTest
        }
        String first = write("a.txt", "one");
        write("a.txt", "two");
        String link = gateway.presignGetVersion(container, "a.txt", first, 5, "attachment", "text/plain");
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setConnector(Connector.AZURE);
        S3ConnectionRepository connections = mock(S3ConnectionRepository.class);
        when(connections.findById(CONNECTION_ID)).thenReturn(Optional.of(connection));
        S3ClientProvider provider = mock(S3ClientProvider.class);
        when(provider.azureRelayClient(any()))
                .thenReturn(client(
                        AzuriteSupport.VERSIONED_ACCOUNT, AzuriteSupport.VERSIONED_ENDPOINT, sasWith(ALL_PERMISSIONS)));
        MockMvc relay = MockMvcBuilders.standaloneSetup(
                        new AzureRelayController(links, connections, provider, Clock.systemUTC()))
                .setControllerAdvice(new StorageExceptionAdvice())
                .build();
        String path = link.substring((FRONT_END + "/be").length());

        assertThat(relay.perform(get(URI.create(path)))
                        .andReturn()
                        .getResponse()
                        .getContentAsString())
                .isEqualTo("one");
        assertThat(relay.perform(get(URI.create(path + "?versionid=2020-01-01T00:00:00.0000000Z")))
                        .andReturn()
                        .getResponse()
                        .getContentAsString())
                .isEqualTo("one");
        gateway.deleteObjectVersion(container, "a.txt", first, FileOperation.all());
        assertThat(relay.perform(get(URI.create(path)))
                        .andReturn()
                        .getResponse()
                        .getStatus())
                .isEqualTo(404);
    }
}
