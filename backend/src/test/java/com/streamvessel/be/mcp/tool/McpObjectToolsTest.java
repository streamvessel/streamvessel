package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.McpTestSecurityContext;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpObjectContent;
import com.streamvessel.be.mcp.dto.McpObjectMetadata;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.StorageItemService;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Instant;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.server.ResponseStatusException;

@ExtendWith(MockitoExtension.class)
class McpObjectToolsTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    @Mock
    private UserService userService;

    @Mock
    private ConnectionShareService connectionShareService;

    @Mock
    private S3ClientProvider s3ClientProvider;

    @Mock
    private S3Service s3Service;

    @Mock
    private StorageGateway gateway;

    @Mock
    private ObjectReader objectReader;

    private final S3ConnectionEntity connection = new S3ConnectionEntity();

    private McpObjectTools tools;

    @BeforeEach
    void setUp() {
        tools = new McpObjectTools(
                new McpCallContext(userService, connectionShareService, s3ClientProvider),
                s3Service,
                objectReader,
                new StorageItemService(),
                McpTestProperties.defaults());
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void theScopeGateRunsBeforeAnyStorageCall() {
        assertThatThrownBy(() -> tools.listObjects(CONNECTION, "bucket", null, null, null, null))
                .isInstanceOf(McpToolException.class);

        verifyNoInteractions(userService, connectionShareService, s3ClientProvider, s3Service);
    }

    /**
     * A read reaches a bucket the connection does not list: whether a bucket is in bounds is the
     * gateway's answer, and an unrestricted connection reaches everything the credentials do. The
     * bucket list cannot be consulted here at all any more — resolution no longer holds the
     * service that would answer — which is the intended shape.
     */
    @Test
    void aReadToolReachesAnyBucketTheCredentialsDo() {
        authenticate(42L);
        resolvesTheGatewayFor("outside");
        when(gateway.listPage(anyString(), anyString(), anyString(), anyInt(), any()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));

        tools.listObjects(CONNECTION, "outside", null, null, null, null);

        verify(gateway).listPage("outside", "", "/", 100, null);
    }

    @Test
    void aStorageFailureBecomesAToolErrorCarryingTheS3ErrorCode() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(anyString(), anyString(), anyString(), anyInt(), any()))
                .thenThrow(StorageException.service("NoSuchBucket", 404, "The specified bucket does not exist", null));

        assertThatThrownBy(() -> tools.listObjects(CONNECTION, "bucket", null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("NoSuchBucket");
    }

    @Test
    void anUnknownConnectionBecomesANotFoundToolErrorRevealingNothing() {
        authenticate(42L);
        when(userService.getUserById(42L)).thenReturn(McpTestAccess.user(42L));
        when(connectionShareService.resolveAccess(any(User.class), any(UUID.class)))
                .thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND, "S3 connection not found"));

        assertThatThrownBy(() -> tools.listObjects(CONNECTION, "bucket", null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessage("S3 connection not found.");
    }

    @Test
    void anOversizedPageRequestIsClampedToTheConfiguredMaximum() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(anyString(), anyString(), anyString(), anyInt(), any()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));

        tools.listObjects(CONNECTION, "bucket", null, 5_000, null, null);

        verify(gateway).listPage("bucket", "", "/", 500, null);
    }

    /** maxKeys(0) is an S3 error, not an empty page — the clamp's lower end is load-bearing. */
    @Test
    void aZeroPageRequestIsClampedUpToOne() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(anyString(), anyString(), anyString(), anyInt(), any()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));

        tools.listObjects(CONNECTION, "bucket", null, 0, null, null);

        verify(gateway).listPage("bucket", "", "/", 1, null);
    }

    @Test
    void aListingPageIsMappedWithItsContinuationToken() {
        authenticate(42L);
        Date modified = Date.from(Instant.parse("2026-08-11T10:15:30Z"));
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(eq("bucket"), eq("docs/"), eq("/"), eq(100), isNull()))
                .thenReturn(new ObjectPage(
                        List.of(new S3ObjectBrief("bucket", "docs/a.txt", 12L, modified)),
                        List.of("docs/sub/"),
                        "next-token"));

        var listing = tools.listObjects(CONNECTION, "bucket", "docs/", null, null, null);

        assertThat(listing.objects()).singleElement().satisfies(entry -> {
            assertThat(entry.key()).isEqualTo("docs/a.txt");
            assertThat(entry.size()).isEqualTo(12L);
            assertThat(entry.lastModified()).isEqualTo(modified.toInstant());
        });
        assertThat(listing.folders()).containsExactly("docs/sub/");
        assertThat(listing.nextPageToken()).isEqualTo("next-token");
        assertThat(listing.truncated()).isTrue();
    }

    /**
     * The delimiter is the whole of what the flag does, and it is invisible in the DTO: a gateway
     * still asked for "/" returns one folder level, which maps to a perfectly well-formed listing.
     */
    @Test
    void recursiveListingAsksTheGatewayForEveryKeyBelowThePrefix() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(eq("bucket"), eq("docs/"), isNull(), eq(100), isNull()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));

        tools.listObjects(CONNECTION, "bucket", "docs/", null, null, true);

        verify(gateway).listPage("bucket", "docs/", null, 100, null);
    }

    @Test
    void metadataIsReadFromTheGatewaysOwnHeaderNames() {
        Map<String, Object> raw = new LinkedHashMap<>();
        raw.put("Content-Type", "text/plain");
        raw.put("Content-Length", 4096L);
        raw.put("Last-Modified", Date.from(Instant.parse("2026-08-11T10:15:30Z")));

        McpObjectMetadata metadata = McpObjectTools.toMetadata(
                "docs/a.txt", new ObjectMeta(raw, Map.of("owner", "alex"), null), List.of("LIST"));

        assertThat(metadata.key()).isEqualTo("docs/a.txt");
        assertThat(metadata.size()).isEqualTo(4096L);
        assertThat(metadata.contentType()).isEqualTo("text/plain");
        assertThat(metadata.lastModified()).isEqualTo(Instant.parse("2026-08-11T10:15:30Z"));
        assertThat(metadata.userMetadata()).containsEntry("owner", "alex");
    }

    /**
     * A missing length is unknown, not zero — {@code read_object} says so with {@code null}, and
     * two tools answering the same unknown two ways is how a model concludes the object is empty.
     */
    @Test
    void metadataFallsBackWhenTheBackendOmitsTheHeaders() {
        McpObjectMetadata metadata =
                McpObjectTools.toMetadata("docs/a.txt", new ObjectMeta(Map.of(), Map.of(), null), List.of("LIST"));

        assertThat(metadata.size()).isNull();
        assertThat(metadata.contentType()).isEqualTo("application/octet-stream");
        assertThat(metadata.lastModified()).isNull();
    }

    @Test
    void anObjectsMetadataCarriesItsEtagAndWhatBothItsLevelAndTheTokenAllow() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        Map<String, Object> raw = new LinkedHashMap<>();
        raw.put("Content-Length", 12L);
        raw.put("ETag", "\"v1\"");
        when(gateway.getObjectMetadata("bucket", "docs/a.md")).thenReturn(new ObjectMeta(raw, Map.of(), "STANDARD"));
        when(gateway.permissionAt("bucket", "docs/a.md")).thenReturn(SharePermission.FULL);

        McpObjectMetadata metadata = tools.getObjectMetadata(CONNECTION, "bucket", "docs/a.md");

        assertThat(metadata.exists()).isTrue();
        assertThat(metadata.isFolder()).isFalse();
        assertThat(metadata.size()).isEqualTo(12L);
        assertThat(metadata.etag()).isEqualTo("\"v1\"");
        assertThat(metadata.storageClass()).isEqualTo("STANDARD");
        // FULL on the connection, but the token holds only List and Open.
        assertThat(metadata.allowed()).containsExactly("LIST", "OPEN");
    }

    @Test
    void aMissingKeyIsAnAnswerAndNotAnError() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(gateway.getObjectMetadata("bucket", "docs/gone.md"))
                .thenThrow(StorageException.service("NoSuchKey", 404, "Not Found", null));
        when(gateway.listPage("bucket", "docs/gone.md/", "/", 1, null))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));

        McpObjectMetadata metadata = tools.getObjectMetadata(CONNECTION, "bucket", "docs/gone.md");

        assertThat(metadata.exists()).isFalse();
        assertThat(metadata.isFolder()).isFalse();
        assertThat(metadata.etag()).isNull();
        assertThat(metadata.allowed()).isNull();
    }

    @Test
    void aFolderNamedWithoutItsSlashIsAnsweredAsAFolder() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(gateway.getObjectMetadata("bucket", "docs"))
                .thenThrow(StorageException.service("NotFound", 404, "Not Found", null));
        when(gateway.listPage("bucket", "docs/", "/", 1, null))
                .thenReturn(new ObjectPage(
                        List.of(new S3ObjectBrief("bucket", "docs/a.md", 1L, new Date())), List.of(), null));
        when(gateway.permissionAt("bucket", "docs/")).thenReturn(SharePermission.WRITE);

        McpObjectMetadata metadata = tools.getObjectMetadata(CONNECTION, "bucket", "docs");

        assertThat(metadata.exists()).isTrue();
        assertThat(metadata.isFolder()).isTrue();
        assertThat(metadata.size()).isNull();
        assertThat(metadata.allowed()).containsExactly("LIST", "OPEN");
    }

    @Test
    void browseOnlyStaysNullWhateverTheToken() {
        assertThat(McpObjectTools.allowedOperations(null, FileOperation.all())).isNull();
        assertThat(McpObjectTools.allowedOperations(SharePermission.READ, FileOperation.all()))
                .containsExactly("LIST", "OPEN");
        // A WRITE share replaces too; a token holding List, Open and Write does not.
        assertThat(McpObjectTools.allowedOperations(
                        SharePermission.FULL, McpScope.WRITE.filePermissions().operations()))
                .containsExactly("LIST", "OPEN", "WRITE");
        assertThat(McpObjectTools.allowedOperations(
                        SharePermission.WRITE, FilePermissions.ON_CURRENT_FILE.operations()))
                .containsExactly("LIST", "OPEN", "WRITE", "REPLACE");
    }

    @Test
    void aDownloadLinkCarriesTheConfiguredExpiry() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "docs/a.txt", 15))
                .thenReturn("https://example.invalid/signed");

        var link = tools.createDownloadLink(CONNECTION, "bucket", "docs/a.txt", null);

        assertThat(link.url()).isEqualTo("https://example.invalid/signed");
        assertThat(link.expiresInMinutes()).isEqualTo(15);
    }

    /** Keys that expire sooner cap the link, which is signed for the lifetime it reports. */
    @Test
    void aDownloadLinkIsSignedForTheLifetimeItReports() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(gateway.effectivePresignMinutes(15)).thenReturn(7);
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "docs/a.txt", 7))
                .thenReturn("https://example.invalid/signed");

        var link = tools.createDownloadLink(CONNECTION, "bucket", "docs/a.txt", null);

        assertThat(link.url()).isEqualTo("https://example.invalid/signed");
        assertThat(link.expiresInMinutes()).isEqualTo(7);
    }

    @Test
    void downloadLinksAnswerOneEntryPerDistinctKeyInOrder() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "b.bin", 30)).thenReturn("https://example.invalid/b");
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "a.bin", 30)).thenReturn("https://example.invalid/a");

        var links = tools.createDownloadLinks(CONNECTION, "bucket", List.of("b.bin", "a.bin", "b.bin"), 30);

        assertThat(links.links())
                .extracting(o -> o.key(), o -> o.url())
                .containsExactly(
                        tuple("b.bin", "https://example.invalid/b"), tuple("a.bin", "https://example.invalid/a"));
        assertThat(links.expiresInMinutes()).isEqualTo(30);
        assertThat(links.created()).isEqualTo(2);
        assertThat(links.failed()).isZero();
        assertThat(links.note()).isEqualTo("2 download link(s), valid for 30 minute(s).");
    }

    /** One refused key must not cost its neighbours their links, nor read as a link. */
    @Test
    void aKeyTheScopeRefusesIsThatKeysOutcomeNotTheCalls() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "in/a.bin", 15))
                .thenReturn("https://example.invalid/a");
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "out/b.bin", 15))
                .thenThrow(ScopeDeniedException.outOfScope());

        var links = tools.createDownloadLinks(CONNECTION, "bucket", List.of("in/a.bin", "out/b.bin", "in/"), null);

        assertThat(links.links().get(0).url()).isEqualTo("https://example.invalid/a");
        assertThat(links.links().get(1).url()).isNull();
        assertThat(links.links().get(1).reason()).contains("list_connections");
        assertThat(links.links().get(2).url()).isNull();
        assertThat(links.links().get(2).reason()).contains("folder prefix");
        assertThat(links.created()).isEqualTo(1);
        assertThat(links.failed()).isEqualTo(2);
        verify(s3Service, never()).getPresignedLinkByKey(any(), anyString(), eq("in/"), anyInt());
    }

    /** A share caps every presign at 60 minutes; the answer must report that, not what was asked. */
    @Test
    void downloadLinksReportTheLifetimeTheGatewayActuallyGave() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(gateway.effectivePresignMinutes(60)).thenReturn(30);
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "a.bin", 30)).thenReturn("https://example.invalid/a");

        var links = tools.createDownloadLinks(CONNECTION, "bucket", List.of("a.bin"), 90);

        assertThat(links.expiresInMinutes()).isEqualTo(30);
        assertThat(links.note()).isEqualTo("1 download link(s), valid for 30 minute(s).");
    }

    /** A provider failure on one key is described in curated words, never the SDK's own text. */
    @Test
    void aStorageFailureOnOneKeyIsCuratedIntoThatKeysReason() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "a.bin", 15))
                .thenThrow(StorageException.service("AccessDenied", 403, "raw sdk text", null));

        var links = tools.createDownloadLinks(CONNECTION, "bucket", List.of("a.bin"), null);

        assertThat(links.links().getFirst().reason())
                .isEqualTo("Storage error AccessDenied (HTTP 403).")
                .doesNotContain("raw sdk text");
        assertThat(links.note()).endsWith("1 key(s) got none - see each entry's reason.");
    }

    /** The connection is resolved before any key is signed, so an unknown one fails the call whole. */
    @Test
    void anUnknownConnectionFailsTheWholeBatch() {
        authenticate(42L);
        when(userService.getUserById(42L)).thenReturn(McpTestAccess.user(42L));
        when(connectionShareService.resolveAccess(any(User.class), any(UUID.class)))
                .thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND, "S3 connection not found"));

        assertThatThrownBy(() -> tools.createDownloadLinks(CONNECTION, "bucket", List.of("a.bin"), null))
                .isInstanceOf(McpToolException.class)
                .hasMessage("S3 connection not found.");
        verifyNoInteractions(s3Service);
    }

    @Test
    void moreKeysThanOneCallTakesAreRefusedBeforeAnyStorageCall() {
        authenticate(42L);
        List<String> keys = IntStream.range(0, 21).mapToObj(i -> "k" + i).toList();

        assertThatThrownBy(() -> tools.createDownloadLinks(CONNECTION, "bucket", keys, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("at most 20");
        verifyNoInteractions(s3ClientProvider, s3Service);
    }

    @Test
    void aBlankKeyRefusesTheWholeBatch() {
        authenticate(42L);

        assertThatThrownBy(() -> tools.createDownloadLinks(CONNECTION, "bucket", List.of("a.bin", " "), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("No links were created");
        assertThatThrownBy(() -> tools.createDownloadLinks(CONNECTION, "bucket", List.of(), null))
                .isInstanceOf(McpToolException.class);
        verifyNoInteractions(s3ClientProvider, s3Service);
    }

    @Test
    void readObjectResolvesTheConnectionAndDelegatesTheSamplingDecision() {
        authenticate(42L);
        McpObjectContent expected = new McpObjectContent("docs/a.txt", 5L, "text/plain", "hello", false, null, null);
        resolvesTheGatewayFor("bucket");
        when(objectReader.read(gateway, "bucket", "docs/a.txt", ReadOptions.head(3)))
                .thenReturn(expected);

        assertThat(tools.readObject(CONNECTION, "bucket", "docs/a.txt", 3, null, null, null, null))
                .isEqualTo(expected);
    }

    /** The reader's own curated errors must reach the model unrewritten by the storage mapping. */
    @Test
    void aReaderRejectionSurvivesTheStorageErrorMapping() {
        authenticate(42L);
        resolvesTheGatewayFor("bucket");
        when(objectReader.read(gateway, "bucket", "docs/a.txt", new ReadOptions(3, 3, null, null, null)))
                .thenThrow(new McpToolException("Pass either head or tail, not both."));

        assertThatThrownBy(() -> tools.readObject(CONNECTION, "bucket", "docs/a.txt", 3, 3, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessage("Pass either head or tail, not both.");
    }

    /** The whole read-side resolution: how the caller reaches the connection, then one client. */
    private void resolvesTheGatewayFor(String bucket) {
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection);
        when(s3ClientProvider.getStorageGateway(any(ConnectionAccess.class), any(Grant.class), anySet(), eq(bucket)))
                .thenReturn(gateway);
        // A mock answers 0 for the interface default, which would read as a link that never lives.
        lenient().when(gateway.effectivePresignMinutes(anyInt())).thenAnswer(i -> i.getArgument(0));
    }

    private static void authenticate(Long userId) {
        McpTestSecurityContext.authenticate(userId, McpScope.READ);
    }
}
