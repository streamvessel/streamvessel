package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.Mockito.*;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.controller.dto.WrittenObjectDto;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.McpTestSecurityContext;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpObjectBrief;
import com.streamvessel.be.mcp.dto.McpUploadLink;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.WriteConflictException;
import com.streamvessel.be.service.model.DeleteResult;
import com.streamvessel.be.service.model.PartialDeleteException;
import com.streamvessel.be.service.model.PartialPrefixCopyException;
import com.streamvessel.be.service.model.PrefixCopy;
import com.streamvessel.be.service.model.PrefixCopyResult;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.DeleteFailure;
import com.streamvessel.be.service.storage.IfMatchCheck;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.ProviderCapabilities;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.nio.charset.StandardCharsets;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockito.ArgumentCaptor;
import org.springframework.security.core.context.SecurityContextHolder;

class McpMutationToolsTest {

    private final S3Service s3Service = mock(S3Service.class);
    private final UserService userService = mock(UserService.class);
    private final ConnectionShareService connectionShareService = mock(ConnectionShareService.class);
    private final S3ClientProvider s3ClientProvider = mock(S3ClientProvider.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final S3ConnectionEntity connection = new S3ConnectionEntity();
    // A 1KB write cap so the too-large cases need no 256KB fixture.
    private final McpMutationTools tools = toolsWith(McpTestProperties.writeMaxBytes(1024));

    private final UUID connectionId = UUID.randomUUID();

    private McpMutationTools toolsWith(McpProperties properties) {
        return new McpMutationTools(
                new McpCallContext(userService, connectionShareService, s3ClientProvider), s3Service, properties);
    }

    @BeforeEach
    void setUp() {
        McpTestAccess.asOwner(userService, connectionShareService, 1L, connection);
        when(s3ClientProvider.getStorageGateway(any(ConnectionAccess.class), any(Grant.class), anySet(), any()))
                .thenReturn(gateway);
        // A mock answers 0 for the interface default, which would read as a link that never lives.
        lenient().when(gateway.effectivePresignMinutes(anyInt())).thenAnswer(i -> i.getArgument(0));
        // Stubbed so the tools get a real brief back: Mockito's null default let a scope-gate
        // assertion pass on an NPE the error mapper had rewritten into an McpToolException.
        when(s3Service.saveObject(any(), any(), any(), any(byte[].class), any(), any()))
                .thenReturn(new WrittenObjectDto(
                        "b",
                        "a.txt",
                        2L,
                        new Date(),
                        SharePermission.FULL,
                        "\"v2\"",
                        IfMatchCheck.CHECKED_BEFORE_WRITE));
        when(s3Service.copyObject(any(), any(), any(), any(), any()))
                .thenReturn(new S3ObjectBrief("b", "c.txt", null, new Date()));
        // What an unrestricted gateway answers; a share at WRITE answers less, which move_prefix
        // has to notice before it copies anything.
        lenient().when(gateway.permissionAt(any(), any())).thenReturn(SharePermission.FULL);
        lenient().when(s3ClientProvider.capabilitiesOf(any())).thenReturn(new ProviderCapabilities(false, false));
        lenient()
                .when(s3Service.presignUpload(any(), any(), any(), anyInt(), anyBoolean(), any()))
                .thenReturn(new PresignedPut("https://signed", Map.of()));
        authenticate(McpScope.FULL);
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void writeObjectRefusesToReplaceAnExistingKeyUnlessOverwriteIsRequested() {
        when(s3Service.doesObjectExist(gateway, "b", "a.txt")).thenReturn(true);

        assertThatThrownBy(() -> tools.writeObject(connectionId, "b", "a.txt", "hi", null, false, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("already exists");

        verify(s3Service, never()).saveObject(any(), any(), any(), any(byte[].class), any(), any());
    }

    @Test
    void writeObjectReplacesAnExistingKeyWhenOverwriteIsRequested() {
        when(s3Service.doesObjectExist(gateway, "b", "a.txt")).thenReturn(true);

        tools.writeObject(connectionId, "b", "a.txt", "hi", null, true, null);

        verify(s3Service)
                .saveObject(
                        eq(gateway),
                        eq("b"),
                        eq("a.txt"),
                        eq("hi".getBytes(StandardCharsets.UTF_8)),
                        eq("text/plain"),
                        isNull());
    }

    /** ifMatch says the object exists, so it needs no overwrite and skips the existence check. */
    @Test
    void writeObjectWithIfMatchPassesTheETagDownWithoutOverwrite() {
        tools.writeObject(connectionId, "b", "a.txt", "hi", null, null, "\"abc\"");

        verify(s3Service).saveObject(eq(gateway), eq("b"), eq("a.txt"), any(byte[].class), any(), eq("\"abc\""));
        verify(s3Service, never()).doesObjectExist(any(), any(), any());
    }

    /** So an agent can chain conditional writes without another get_object_metadata. */
    @Test
    void writeObjectReturnsTheETagOfTheRevisionItWrote() {
        McpObjectBrief written = tools.writeObject(connectionId, "b", "a.txt", "hi", null, null, "\"v1\"");

        assertThat(written.etag()).isEqualTo("\"v2\"");
    }

    /** So an agent can tell the user when a provider left the condition to a compare before the write. */
    @Test
    void writeObjectReportsHowItsIfMatchWasHeld() {
        McpObjectBrief written = tools.writeObject(connectionId, "b", "a.txt", "hi", null, null, "\"v1\"");

        assertThat(written.ifMatchCheck()).isEqualTo("CHECKED_BEFORE_WRITE");
    }

    /** Found by the backend's own compare, so there is no provider answer to log; the refusal is the same. */
    @Test
    void writeObjectWithARevisionFoundStaleBeforeWritingIsRefusedInWords() {
        when(s3Service.saveObject(any(), any(), any(), any(byte[].class), any(), eq("\"old\"")))
                .thenThrow(WriteConflictException.foundBeforeWrite("\"old\"", "\"new\""));

        assertThatThrownBy(() -> tools.writeObject(connectionId, "b", "a.txt", "hi", null, null, "\"old\""))
                .isInstanceOf(McpToolException.class)
                .hasMessage("The object changed since you read it; read it again before writing. Nothing was written.");
    }

    @Test
    void writeObjectWithAStaleIfMatchIsRefusedInWords() {
        when(s3Service.saveObject(any(), any(), any(), any(byte[].class), any(), eq("\"old\"")))
                .thenThrow(new WriteConflictException(
                        StorageException.service("PreconditionFailed", 412, "At least one condition failed", null)));

        assertThatThrownBy(() -> tools.writeObject(connectionId, "b", "a.txt", "hi", null, null, "\"old\""))
                .isInstanceOf(McpToolException.class)
                .hasMessage("The object changed since you read it; read it again before writing. Nothing was written.")
                .hasNoCause();
    }

    @Test
    void writeObjectWithIfMatchOnADeletedObjectSaysItIsGone() {
        when(s3Service.saveObject(any(), any(), any(), any(byte[].class), any(), eq("\"old\"")))
                .thenThrow(StorageException.service("NoSuchKey", 404, "The specified key does not exist.", null));

        assertThatThrownBy(() -> tools.writeObject(connectionId, "b", "a.txt", "hi", null, null, "\"old\""))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("'a.txt' no longer exists")
                .hasNoCause();
    }

    /** Without ifMatch a 412 is no conflict of the caller's making and stays the provider's error. */
    @Test
    void writeObjectWithoutIfMatchReportsA412AsTheStorageError() {
        when(s3Service.saveObject(any(), any(), any(), any(byte[].class), any(), any()))
                .thenThrow(StorageException.service("PreconditionFailed", 412, "At least one condition failed", null));

        assertThatThrownBy(() -> tools.writeObject(connectionId, "b", "a.txt", "hi", null, false, null))
                .isInstanceOf(McpToolException.class)
                .hasMessage("Storage error PreconditionFailed (HTTP 412).");
    }

    /** Resolving the row twice would cost a discarded S3 client, and consulting the bucket list a
     *  live ListBuckets, on every call. */
    @Test
    void writeObjectResolvesTheConnectionOnce() {
        tools.writeObject(connectionId, "b", "a.txt", "hi", null, false, null);

        verifyTheConnectionWasResolvedOnce();
    }

    /** ASCII: characters and bytes agree, so the char short-circuit is what answers. */
    @Test
    void writeObjectRejectsContentOverTheCapOnItsCharacterCount() {
        when(s3Service.doesObjectExist(any(), any(), any())).thenReturn(false);

        assertThatThrownBy(() -> tools.writeObject(connectionId, "b", "a.txt", "x".repeat(2000), null, false, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("too large")
                .hasMessageContaining("2000 characters");
    }

    /** Under the cap in characters, over it in UTF-8 bytes — the only shape that tells the byte
     *  guard apart from the character short-circuit. */
    @Test
    void writeObjectRejectsContentOnlyTheByteCountCatches() {
        when(s3Service.doesObjectExist(any(), any(), any())).thenReturn(false);
        String multiByte = "漢".repeat(400);
        assertThat(multiByte).hasSizeLessThan(1024);
        assertThat(multiByte.getBytes(StandardCharsets.UTF_8)).hasSizeGreaterThan(1024);

        assertThatThrownBy(() -> tools.writeObject(connectionId, "b", "a.txt", multiByte, null, false, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("too large")
                .hasMessageContaining("1200 bytes");

        verify(s3Service, never()).saveObject(any(), any(), any(), any(byte[].class), any(), any());
    }

    @Test
    void writeObjectRequiresWriteScope() {
        authenticate(McpScope.READ);

        assertThatThrownBy(() -> tools.writeObject(connectionId, "b", "a.txt", "hi", null, false, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files");
    }

    @Test
    void createUploadLinkRequiresWriteScope() {
        authenticate(McpScope.READ);

        assertThatThrownBy(() -> tools.createUploadLink(
                        connectionId, "b", "a.txt", null, null, null, null, null, null, false, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files");

        verify(s3Service, never()).presignUpload(any(), any(), any(), anyInt(), anyBoolean(), any());
    }

    @Test
    void createUploadLinkRefusesAnExistingKeyUnlessOverwriteIsRequested() {
        when(s3Service.doesObjectExist(gateway, "b", "a.txt")).thenReturn(true);

        assertThatThrownBy(() -> tools.createUploadLink(
                        connectionId, "b", "a.txt", null, null, null, null, null, null, false, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("already exists");

        verify(s3Service, never()).presignUpload(any(), any(), any(), anyInt(), anyBoolean(), any());
    }

    @Test
    void createUploadLinkSignsAReplacementWhenOverwriteIsRequested() {
        when(s3Service.doesObjectExist(gateway, "b", "a.txt")).thenReturn(true);

        tools.createUploadLink(connectionId, "b", "a.txt", null, null, null, null, null, null, true, null);

        verify(s3Service).presignUpload(eq(gateway), eq("b"), eq("a.txt"), eq(15), anyBoolean(), any());
    }

    /** Keys that expire sooner cap the link, which is signed for the lifetime it reports. */
    @Test
    void createUploadLinkIsSignedForTheLifetimeItReports() {
        when(gateway.effectivePresignMinutes(15)).thenReturn(9);
        when(s3Service.presignUpload(eq(gateway), eq("b"), eq("a.txt"), eq(9), anyBoolean(), any()))
                .thenReturn(new PresignedPut("https://example.invalid/put", Map.of()));

        McpUploadLink link =
                tools.createUploadLink(connectionId, "b", "a.txt", null, null, null, null, null, null, true, null);

        assertThat(link.url()).isEqualTo("https://example.invalid/put");
        assertThat(link.expiresInMinutes()).isEqualTo(9);
    }

    @Test
    void copyObjectRefusesToReplaceAnExistingDestinationUnlessOverwriteIsRequested() {
        when(s3Service.doesObjectExist(gateway, "b", "c.txt")).thenReturn(true);

        assertThatThrownBy(() -> tools.copyObject(connectionId, "b", "a.txt", "b", "c.txt", false))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("already exists");

        verify(s3Service, never()).copyObject(any(), any(), any(), any(), any());
    }

    @Test
    void copyObjectReplacesAnExistingDestinationWhenOverwriteIsRequested() {
        when(s3Service.doesObjectExist(gateway, "b", "c.txt")).thenReturn(true);

        tools.copyObject(connectionId, "b", "a.txt", "b", "c.txt", true);

        verify(s3Service).copyObject(gateway, "b", "a.txt", "b", "c.txt");
    }

    @Test
    void copyObjectRequiresWriteScope() {
        authenticate(McpScope.READ);

        assertThatThrownBy(() -> tools.copyObject(connectionId, "b", "a.txt", "b", "c.txt", false))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files");

        verify(s3Service, never()).copyObject(any(), any(), any(), any(), any());
    }

    /** Source and destination in genuinely different buckets, and the row read once per call. */
    @Test
    void copyObjectSucceedsAcrossTwoDifferentBuckets() {

        tools.copyObject(connectionId, "a", "a.txt", "b", "c.txt", false);

        verify(s3Service).copyObject(gateway, "a", "a.txt", "b", "c.txt");
        verifyTheConnectionWasResolvedOnce();
    }

    /** A denied LIST proves nothing about a bucket's existence, and a least-privilege
     *  PUT-but-not-LIST identity must not lose this tool while write_object keeps working.
     *  Probed at the key, not the bucket root, which a prefix-scoped caller cannot list. */
    @Test
    void createUploadLinkTreatsAnAccessDeniedReachabilityProbeAsReachable() {
        when(gateway.listPage(eq("b"), eq("a.txt"), isNull(), eq(1), isNull()))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));
        tools.createUploadLink(connectionId, "b", "a.txt", null, null, null, null, null, null, false, null);

        verify(s3Service).presignUpload(eq(gateway), eq("b"), eq("a.txt"), eq(15), anyBoolean(), any());
    }

    /** Bad keys or a refused key trade would refuse the PUT too, so neither counts as a LIST denial. */
    @ParameterizedTest
    @MethodSource("refusalsThatAreNoListDenial")
    void createUploadLinkRefusesWhenTheKeysThemselvesAreRefused(StorageException refusal) {
        when(gateway.listPage(eq("b"), eq("a.txt"), isNull(), eq(1), isNull())).thenThrow(refusal);

        assertThatThrownBy(() -> tools.createUploadLink(
                        connectionId, "b", "a.txt", null, null, null, null, null, null, false, null))
                .isInstanceOf(McpToolException.class);

        verify(s3Service, never()).presignUpload(any(), any(), any(), anyInt(), anyBoolean(), any());
    }

    static Stream<StorageException> refusalsThatAreNoListDenial() {
        return Stream.of(
                StorageException.service("InvalidAccessKeyId", 403, "Forbidden", null),
                StorageException.service("AccessDenied", 403, "Forbidden", null).fromSts(false),
                // A bare 403 names no denial: it may come from a proxy in front of the storage.
                StorageException.service(null, 403, "Forbidden", null));
    }

    /** The AccessDenied carve-out must not swallow a genuine failure — a missing bucket still refuses. */
    @Test
    void createUploadLinkStillRefusesAGenuinelyUnreachableBucket() {
        when(gateway.listPage(eq("b"), eq("a.txt"), isNull(), eq(1), isNull()))
                .thenThrow(StorageException.service("NoSuchBucket", 404, "The specified bucket does not exist", null));

        assertThatThrownBy(() -> tools.createUploadLink(
                        connectionId, "b", "a.txt", null, null, null, null, null, null, false, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("NoSuchBucket");

        verify(s3Service, never()).presignUpload(any(), any(), any(), anyInt(), anyBoolean(), any());
    }

    /** Each is stored on the object only by being signed in, so each must reach the presign. */
    @Test
    void createUploadLinkSignsTheContentHeadersAndUserMetadataAndHandsBackTheHeaders() {
        when(s3Service.presignUpload(any(), any(), any(), anyInt(), anyBoolean(), any()))
                .thenReturn(new PresignedPut(
                        "https://signed", Map.of("content-type", "image/png", "x-amz-meta-stage", "final")));

        McpUploadLink result = tools.createUploadLink(
                connectionId,
                "b",
                "a.png",
                "image/png",
                "gzip",
                null,
                "no-cache",
                "inline",
                Map.of("stage", "final"),
                false,
                null);

        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(s3Service).presignUpload(eq(gateway), eq("b"), eq("a.png"), eq(15), anyBoolean(), attributes.capture());
        assertThat(attributes.getValue().contentType()).isEqualTo("image/png");
        assertThat(attributes.getValue().contentEncoding()).isEqualTo("gzip");
        assertThat(attributes.getValue().cacheControl()).isEqualTo("no-cache");
        assertThat(attributes.getValue().contentDisposition()).isEqualTo("inline");
        assertThat(attributes.getValue().userMetadata()).containsExactly(Map.entry("stage", "final"));
        assertThat(result.headers())
                .containsOnly(Map.entry("content-type", "image/png"), Map.entry("x-amz-meta-stage", "final"));
    }

    /** A type no header can carry would fail inside the SDK; said in words before anything is signed. */
    @Test
    void createUploadLinkRefusesAHeaderValueAHeaderCannotCarry() {
        assertThatThrownBy(() -> tools.createUploadLink(
                        connectionId,
                        "b",
                        "a.txt",
                        "text/plain\r\nx-amz-acl: public-read",
                        null,
                        null,
                        null,
                        null,
                        null,
                        false,
                        null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("contentType contains a character an HTTP header cannot carry");

        verify(s3Service, never()).presignUpload(any(), any(), any(), anyInt(), anyBoolean(), any());
    }

    /** A blank header would be signed empty, which most clients drop; it counts as left out. */
    @Test
    void createUploadLinkTreatsABlankHeaderAsLeftOut() {
        tools.createUploadLink(connectionId, "b", "a.txt", "", " ", null, null, null, null, false, null);

        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(s3Service).presignUpload(eq(gateway), eq("b"), eq("a.txt"), eq(15), anyBoolean(), attributes.capture());
        assertThat(attributes.getValue().contentType()).isNull();
        assertThat(attributes.getValue().contentEncoding()).isNull();
    }

    @Test
    void writeObjectRefusesAContentTypeAHeaderCannotCarry() {
        assertThatThrownBy(() -> tools.writeObject(connectionId, "b", "a.txt", "hi", "text/plain\nx: y", false, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("contentType contains a character");

        verify(s3Service, never()).saveObject(any(), any(), any(), any(byte[].class), any(), any());
    }

    /** Only AWS is known to honour If-None-Match on a PUT, so only there is the link create-only. */
    @Test
    void createUploadLinkIsCreateOnlyOnAwsUnlessOverwriteIsRequested() {
        when(s3ClientProvider.capabilitiesOf(any())).thenReturn(new ProviderCapabilities(true, true));

        tools.createUploadLink(connectionId, "b", "new.txt", null, null, null, null, null, null, null, null);
        tools.createUploadLink(connectionId, "b", "replace.txt", null, null, null, null, null, null, true, null);

        verify(s3Service).presignUpload(eq(gateway), eq("b"), eq("new.txt"), eq(15), eq(true), any());
        verify(s3Service).presignUpload(eq(gateway), eq("b"), eq("replace.txt"), eq(15), eq(false), any());
    }

    /** An S3-compatible provider may ignore the condition, and a header that promises nothing is worse. */
    @Test
    void createUploadLinkIsNotCreateOnlyOnAProviderThatMayIgnoreTheCondition() {
        when(s3ClientProvider.capabilitiesOf(any())).thenReturn(new ProviderCapabilities(false, false));

        tools.createUploadLink(connectionId, "b", "new.txt", null, null, null, null, null, null, false, null);

        verify(s3Service).presignUpload(eq(gateway), eq("b"), eq("new.txt"), eq(15), eq(false), any());
    }

    /** Refused before anything is signed: a link carrying metadata S3 will reject is a dead link. */
    @Test
    void createUploadLinkRefusesMetadataThatCannotBeStored() {
        assertThatThrownBy(() -> tools.createUploadLink(
                        connectionId, "b", "a.txt", null, null, null, null, null, Map.of("bad name", "v"), false, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("cannot be stored");

        verify(s3Service, never()).presignUpload(any(), any(), any(), anyInt(), anyBoolean(), any());
    }

    /** 900 Latin-1 characters fit stored but not signed; see UserMetadataRulesTest. */
    @Test
    void createUploadLinkRefusesMetadataOverTheCeilingOnceSignedAndPointsAtMultipart() {
        assertThatThrownBy(() -> tools.createUploadLink(
                        connectionId,
                        "b",
                        "a.txt",
                        null,
                        null,
                        null,
                        null,
                        null,
                        Map.of("note", "é".repeat(900)),
                        false,
                        null))
                .isInstanceOf(McpToolException.class)
                .hasMessageStartingWith("That metadata is too large for an upload link: it exceeds S3's 2048-byte")
                .hasMessageContaining("base64")
                .hasMessageContaining("start_multipart_upload");

        verifyNoInteractions(s3ClientProvider, gateway);
        verify(s3Service, never()).presignUpload(any(), any(), any(), anyInt(), anyBoolean(), any());
    }

    // --- move_object ---------------------------------------------------------------------

    @Test
    void moveObjectRequiresFullScopeBecauseItDeletesTheSource() {
        authenticate(McpScope.WRITE);

        assertThatThrownBy(() -> tools.moveObject(connectionId, "b", "a.txt", "b", "c.txt", false))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Replace and delete");

        verify(s3Service, never()).copyObject(any(), any(), any(), any(), any());
    }

    /** The guard must run before the copy: a move also deletes the source, so the wrong order
     *  clobbers the destination AND destroys the source. */
    @Test
    void moveObjectRefusesToReplaceAnExistingDestinationUnlessOverwriteIsRequested() {
        when(s3Service.doesObjectExist(gateway, "b", "c.txt")).thenReturn(true);

        assertThatThrownBy(() -> tools.moveObject(connectionId, "b", "a.txt", "b", "c.txt", false))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("already exists");

        verify(s3Service, never()).copyObject(any(), any(), any(), any(), any());
        verify(s3Service, never()).deleteObject(any(), any(), any());
    }

    @Test
    void moveObjectReplacesAnExistingDestinationAndDeletesTheSourceWhenOverwriteIsRequested() {
        when(s3Service.doesObjectExist(gateway, "b", "c.txt")).thenReturn(true);
        when(s3Service.copyObject(any(), any(), any(), any(), any()))
                .thenReturn(new S3ObjectBrief("b", "c.txt", 2L, new Date()));

        McpObjectBrief result = tools.moveObject(connectionId, "b", "a.txt", "b", "c.txt", true);

        assertThat(result.bucket()).isEqualTo("b");
        assertThat(result.key()).isEqualTo("c.txt");
        verify(s3Service).copyObject(gateway, "b", "a.txt", "b", "c.txt");
        verify(s3Service).deleteObject(gateway, "b", "a.txt");
    }

    /**
     * A move onto its own source removes the object it just wrote, and the overwrite guard's advice
     * ("pass overwrite=true") walks the caller straight into that — so the identity check has to
     * run first.
     *
     * <p>{@code overwrite=false} is the case that pins the ordering: at {@code true} the overwrite
     * guard short-circuits on the flag alone, so a check moved below it still passes.
     */
    @Test
    void moveObjectRefusesToMoveAnObjectOntoItselfRatherThanAdvisingAnOverwrite() {
        when(s3Service.doesObjectExist(gateway, "b", "a.txt")).thenReturn(true);

        for (boolean overwrite : new boolean[] {false, true}) {
            assertThatThrownBy(() -> tools.moveObject(connectionId, "b", "a.txt", "b", "a.txt", overwrite))
                    .as("overwrite=%s", overwrite)
                    .isInstanceOf(McpToolException.class)
                    .hasMessageContaining("onto itself")
                    .hasMessageContaining("b/a.txt")
                    .hasMessageNotContaining("overwrite=true");
        }

        verify(s3Service, never()).copyObject(any(), any(), any(), any(), any());
        verify(s3Service, never()).deleteObject(any(), any(), any());
    }

    /**
     * The identity check runs before the bucket boundary, so a self-move against an excluded bucket
     * reports the self-move. The other order is not merely a worse message: it tells the caller to
     * pick a listed bucket, and doing so lands them on the destructive shape this refuses.
     */
    @Test
    void aSelfCopyOrMoveIsReportedAsSuchEvenWhenTheBucketIsOutsideTheConnectionsList() {
        assertThatThrownBy(() -> tools.copyObject(connectionId, "outside", "a.txt", "outside", "a.txt", false))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("onto itself")
                .hasMessageNotContaining("list_buckets");

        assertThatThrownBy(() -> tools.moveObject(connectionId, "outside", "a.txt", "outside", "a.txt", false))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("onto itself")
                .hasMessageNotContaining("list_buckets");
    }

    /** Harmless where move is not, but the backends disagree about what "harmless" means (a no-op
     *  on MinIO-family, an InvalidRequest on real AWS), so the pair is refused identically. */
    @Test
    void copyObjectRefusesToCopyAnObjectOntoItself() {
        assertThatThrownBy(() -> tools.copyObject(connectionId, "b", "a.txt", "b", "a.txt", true))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("onto itself")
                .hasMessageContaining("b/a.txt");

        verify(s3Service, never()).copyObject(any(), any(), any(), any(), any());
    }

    /** Same key in two different buckets is a real move, not a self-move. */
    @Test
    void moveObjectAllowsTheSameKeyInADifferentBucket() {
        when(s3Service.copyObject(any(), any(), any(), any(), any()))
                .thenReturn(new S3ObjectBrief("b", "a.txt", 2L, new Date()));

        tools.moveObject(connectionId, "a", "a.txt", "b", "a.txt", false);

        verify(s3Service).copyObject(gateway, "a", "a.txt", "b", "a.txt");
        verify(s3Service).deleteObject(gateway, "a", "a.txt");
    }

    /** A bare storage error here is byte-identical to a failed copy, so the model cannot tell
     *  "nothing happened" from "half happened" while two copies exist. */
    @Test
    void moveObjectReportsTheHalfDoneStateWhenTheSourceDeleteFails() {
        when(s3Service.copyObject(any(), any(), any(), any(), any()))
                .thenReturn(new S3ObjectBrief("b", "c.txt", 2L, new Date()));
        doThrow(StorageException.service("AccessDenied", 403, "Access Denied", null))
                .when(s3Service)
                .deleteObject(gateway, "b", "a.txt");

        assertThatThrownBy(() -> tools.moveObject(connectionId, "b", "a.txt", "b", "c.txt", false))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Copied to 'b/c.txt'")
                .hasMessageContaining("'b/a.txt'")
                .hasMessageContaining("half done")
                .hasMessageContaining("AccessDenied");
    }

    /** The copy test's twin, for move. */
    @Test
    void moveObjectSucceedsAcrossTwoDifferentBuckets() {
        when(s3Service.copyObject(any(), any(), any(), any(), any()))
                .thenReturn(new S3ObjectBrief("b", "c.txt", 2L, new Date()));

        tools.moveObject(connectionId, "a", "a.txt", "b", "c.txt", false);

        verify(s3Service).copyObject(gateway, "a", "a.txt", "b", "c.txt");
        verifyTheConnectionWasResolvedOnce();
    }

    // --- delete_object ---------------------------------------------------------------------

    @Test
    void deleteObjectRequiresFullScope() {
        authenticate(McpScope.WRITE);

        assertThatThrownBy(() -> tools.deleteObject(connectionId, "b", "a.txt"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Replace and delete");

        verify(s3Service, never()).deleteObject(any(), any(), any());
    }

    /** S3 answers a DELETE for a key that never existed exactly as it answers a real one, so the
     *  wording has to be true in both cases. */
    @Test
    void deleteObjectReportsAnAcceptedRequestRatherThanAConfirmedDeletion() {
        String result = tools.deleteObject(connectionId, "b", "a.txt");

        assertThat(result).contains("a.txt").doesNotContain("Deleted");
        verify(s3Service).deleteObject(gateway, "b", "a.txt");
    }

    // --- delete_prefix ---------------------------------------------------------------------

    /** Asserts "non-empty" specifically: the trailing-slash message also contains "prefix", so a
     *  looser assertion passes whichever clause fired. */
    @Test
    void deletePrefixRejectsAnEmptyPrefix() {
        assertThatThrownBy(() -> tools.deletePrefix(connectionId, "b", "", null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("non-empty");
    }

    @Test
    void deletePrefixRejectsTheBucketRoot() {
        assertThatThrownBy(() -> tools.deletePrefix(connectionId, "b", "/", null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("non-empty");
    }

    /**
     * "old-logs" also matches "old-logs-archive/...", so the slash is required rather than
     * silently added — see McpMutationTools#requirePrefixScopedToAFolder.
     *
     * <p>The message is asserted whole rather than sampled: it shipped with an unsubstituted
     * {@code %s}, which {@code contains("/")} could not see.
     */
    @Test
    void deletePrefixRejectsAPrefixNotEndingInASlashBecauseItWouldMatchSiblings() {
        assertThatThrownBy(() -> tools.deletePrefix(connectionId, "b", "old-logs", null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("'old-logs' must end in '/'")
                .hasMessageContaining("'old-logs-archive/...'")
                .hasMessageNotContaining("%s");

        verify(s3Service, never()).deleteObjectsByPrefixPaged(any(), any(), anyString(), anyInt(), any());
    }

    @Test
    void deletePrefixRequiresFullScope() {
        authenticate(McpScope.WRITE);

        assertThatThrownBy(() -> tools.deletePrefix(connectionId, "b", "bulk/", null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Replace and delete");

        verify(s3Service, never()).deleteObjectsByPrefixPaged(any(), any(), anyString(), anyInt(), any());
    }

    @Test
    void deletePrefixReportsTruncationSoThePartialDeleteIsNotMistakenForSuccess() {
        McpMutationTools cappedAt500 = toolsWith(McpTestProperties.deletePrefixMaxObjects(500));
        when(s3Service.deleteObjectsByPrefixPaged(eq(gateway), eq("b"), eq("bulk/"), eq(500), any()))
                .thenReturn(new DeleteResult(500, List.of(), true));

        var result = cappedAt500.deletePrefix(connectionId, "b", "bulk/", null);

        assertThat(result.truncated()).isTrue();
        assertThat(result.note()).contains("remain");
    }

    @Test
    void deletePrefixReportsTheBackendsOwnCount() {
        when(s3Service.deleteObjectsByPrefixPaged(eq(gateway), eq("b"), eq("bulk/"), eq(10_000), any()))
                .thenReturn(new DeleteResult(42, List.of(), false));

        var result = tools.deletePrefix(connectionId, "b", "bulk/", null);

        assertThat(result.deleted()).isEqualTo(42);
        assertThat(result.failed()).isZero();
        assertThat(result.truncated()).isFalse();
        assertThat(result.note())
                .contains("Deleted 42 objects under 'bulk/'")
                .doesNotContain("remain")
                .doesNotContain("refused");
    }

    /** A silent partial delete is the failure mode: the objects are still there. */
    @Test
    void deletePrefixNamesTheObjectsTheBackendRefused() {
        when(s3Service.deleteObjectsByPrefixPaged(eq(gateway), eq("b"), eq("bulk/"), eq(10_000), any()))
                .thenReturn(new DeleteResult(
                        40,
                        List.of(
                                new DeleteFailure("bulk/locked.txt", "AccessDenied", "Access Denied"),
                                new DeleteFailure("bulk/held.txt", "AccessDenied", "Access Denied")),
                        false));

        var result = tools.deletePrefix(connectionId, "b", "bulk/", null);

        assertThat(result.deleted()).isEqualTo(40);
        assertThat(result.failed()).isEqualTo(2);
        assertThat(result.note())
                .contains("Deleted 40 objects under 'bulk/'")
                .contains("2 object(s) were refused")
                .contains("bulk/locked.txt")
                .contains("AccessDenied")
                .contains("still exist");
    }

    /** A failure on page 2 leaves page 1 — up to 1000 objects — already gone, and nothing can undo
     *  them; the count is the least the model can be told. */
    @Test
    void deletePrefixSaysHowManyWentBeforeAFailurePartwayThrough() {
        when(s3Service.deleteObjectsByPrefixPaged(eq(gateway), eq("b"), eq("bulk/"), eq(10_000), any()))
                .thenThrow(new PartialDeleteException(
                        1000, StorageException.service("AccessDenied", 403, "Access Denied", null)));

        assertThatThrownBy(() -> tools.deletePrefix(connectionId, "b", "bulk/", null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Deleted 1000 objects under 'bulk/'")
                .hasMessageContaining("AccessDenied")
                .hasMessageContaining("remain");
    }

    // --- copy_prefix / move_prefix ----------------------------------------------------------

    @Test
    void copyPrefixRequiresWriteAndMovePrefixRequiresFull() {
        authenticate(McpScope.READ);
        assertThatThrownBy(() -> tools.copyPrefix(connectionId, "b", "logs/", "b", "archive/", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files");

        authenticate(McpScope.WRITE);
        assertThatThrownBy(() -> tools.movePrefix(connectionId, "b", "logs/", "b", "archive/", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Replace and delete");

        verify(s3Service, never()).copyObjectsByPrefixPaged(any(), any(), anyInt(), any());
    }

    /** The same rule delete_prefix follows: 'logs' would also match 'logs-archive/...'. */
    @Test
    void copyPrefixRequiresBothPrefixesToNameAFolder() {
        assertThatThrownBy(() -> tools.copyPrefix(connectionId, "b", "logs", "b", "archive/", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("must end in '/'");
        assertThatThrownBy(() -> tools.copyPrefix(connectionId, "b", "logs/", "b", "archive", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("must end in '/'");

        verify(s3Service, never()).copyObjectsByPrefixPaged(any(), any(), anyInt(), any());
    }

    /**
     * Both directions, and with overwrite=true — which switches off the occupied-destination check
     * that was catching the second one by accident. Moving 'data/' to the root rewrites
     * 'data/data/x' onto 'data/x', a key the walk already listed and is about to move in turn, so
     * the original is replaced and then deleted.
     */
    @Test
    void aPrefixNestedInsideTheOtherIsRefusedInEitherDirectionEvenWhenOverwriting() {
        assertThatThrownBy(() -> tools.copyPrefix(connectionId, "b", "logs/", "b", "logs/old/", true, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("nested");
        assertThatThrownBy(() -> tools.movePrefix(connectionId, "b", "data/", "b", "", true, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("nested");

        verify(s3Service, never()).copyObjectsByPrefixPaged(any(), any(), anyInt(), any());
    }

    /**
     * A share at WRITE copies happily and is refused at the first delete — which lands after the
     * page's copies have. Unchecked, the folder is duplicated onto the owner's bill and the answer
     * mentions none of it.
     */
    @Test
    void movePrefixRefusesBeforeCopyingWhenItCannotDeleteTheSource() {
        when(gateway.permissionAt("b", "logs/")).thenReturn(SharePermission.WRITE);

        assertThatThrownBy(() -> tools.movePrefix(connectionId, "b", "logs/", "b", "archive/", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("permission to delete")
                .hasMessageContaining("copy_prefix");

        verify(s3Service, never()).copyObjectsByPrefixPaged(any(), any(), anyInt(), any());
    }

    /** A console-created folder is a zero-byte object keyed exactly as the prefix. Calling that
     *  "already holds objects" would send the caller to overwrite=true for an empty folder. */
    @Test
    void aFolderMarkerAtTheDestinationDoesNotCountAsAnOccupant() {
        when(gateway.listPage(eq("b"), eq("archive/"), any(), anyInt(), any()))
                .thenReturn(
                        new ObjectPage(List.of(new S3ObjectBrief("b", "archive/", 0L, new Date())), List.of(), null));
        when(s3Service.copyObjectsByPrefixPaged(any(), any(), anyInt(), any()))
                .thenReturn(new PrefixCopyResult(2, List.of(), false));

        var result = tools.copyPrefix(connectionId, "b", "logs/", "b", "archive/", null, null);

        assertThat(result.copied()).isEqualTo(2);
    }

    /**
     * The same prefix in another bucket is a different place. Also the one place the request itself
     * is asserted: wire both tools to the same {@code move} value and nothing else here notices.
     */
    @Test
    void copyPrefixAllowsTheSamePrefixInAnotherBucketAndAsksForACopyNotAMove() {
        when(gateway.listPage(eq("other"), eq("logs/"), any(), anyInt(), any()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));
        when(s3Service.copyObjectsByPrefixPaged(any(), any(), anyInt(), any()))
                .thenReturn(new PrefixCopyResult(0, List.of(), false));

        tools.copyPrefix(connectionId, "b", "logs/", "other", "logs/", null, null);

        ArgumentCaptor<PrefixCopy> asked = ArgumentCaptor.forClass(PrefixCopy.class);
        verify(s3Service).copyObjectsByPrefixPaged(any(), asked.capture(), anyInt(), any());
        assertThat(asked.getValue().move()).isFalse();
        assertThat(asked.getValue().destinationBucket()).isEqualTo("other");
        assertThat(asked.getValue().destinationPrefix()).isEqualTo("logs/");
    }

    /** One listing, not a HEAD per object - the check is about the folder, not each key. */
    @Test
    void copyPrefixRefusesADestinationThatAlreadyHoldsObjectsUnlessOverwriting() {
        when(gateway.listPage(eq("b"), eq("archive/"), any(), anyInt(), any()))
                .thenReturn(new ObjectPage(
                        List.of(new S3ObjectBrief("b", "archive/there.txt", 1L, new Date())), List.of(), null));

        assertThatThrownBy(() -> tools.copyPrefix(connectionId, "b", "logs/", "b", "archive/", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("already holds objects")
                .hasMessageContaining("archive/there.txt");
        verify(s3Service, never()).copyObjectsByPrefixPaged(any(), any(), anyInt(), any());

        when(s3Service.copyObjectsByPrefixPaged(any(), any(), anyInt(), any()))
                .thenReturn(new PrefixCopyResult(3, List.of(), false));
        var forced = tools.copyPrefix(connectionId, "b", "logs/", "b", "archive/", true, null);

        assertThat(forced.copied()).isEqualTo(3);
    }

    /**
     * The ceiling is asserted, not {@code anyInt()}: passing the delete ceiling here instead is a
     * plausible slip that would quote the wrong number to the model and break no other test. The
     * continuation advice differs from a copy's, because a move's sources are already gone.
     */
    @Test
    void movePrefixReportsSourcesLeftBehindTruncationAndItsOwnCeiling() {
        McpMutationTools cappedAt3 = toolsWith(McpTestProperties.copyPrefixMaxObjects(3));
        when(gateway.listPage(eq("b"), eq("archive/"), any(), anyInt(), any()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));
        when(s3Service.copyObjectsByPrefixPaged(any(), any(), eq(3), any()))
                .thenReturn(new PrefixCopyResult(
                        3, List.of(new DeleteFailure("logs/locked.txt", "AccessDenied", "Access Denied")), true));

        var result = cappedAt3.movePrefix(connectionId, "b", "logs/", "b", "archive/", null, null);

        assertThat(result.copied()).isEqualTo(3);
        assertThat(result.sourcesKept()).isEqualTo(1);
        assertThat(result.truncated()).isTrue();
        assertThat(result.note())
                .contains("Moved 3 objects")
                .contains("3-object limit")
                .contains("Call it again to continue")
                .contains("exist in both places")
                .contains("logs/locked.txt");
    }

    /** A copy's sources are all still there, so repeating would restart and be refused by its own
     *  destination check — the opposite advice from a move's. */
    @Test
    void copyPrefixTruncationSendsTheCallerToTheSubFoldersInstead() {
        when(gateway.listPage(eq("b"), eq("archive/"), any(), anyInt(), any()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));
        when(s3Service.copyObjectsByPrefixPaged(any(), any(), anyInt(), any()))
                .thenReturn(new PrefixCopyResult(500, List.of(), true));

        var result = tools.copyPrefix(connectionId, "b", "logs/", "b", "archive/", null, null);

        assertThat(result.note()).contains("sub-folders").doesNotContain("Call it again to continue");
    }

    /**
     * At the shipped ceiling the whole run is one page, and a page's sources go only after all its
     * copies land — so a failure part-way has removed nothing. Claiming "their sources are gone"
     * there reports a folder destroyed that is entirely still in place.
     */
    @Test
    void movePrefixSaysHowManySourcesActuallyWentBeforeAFailurePartwayThrough() {
        when(gateway.listPage(eq("b"), eq("archive/"), any(), anyInt(), any()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));
        when(s3Service.copyObjectsByPrefixPaged(any(), any(), anyInt(), any()))
                .thenThrow(new PartialPrefixCopyException(
                        120, 0, StorageException.service("AccessDenied", 403, "Access Denied", null)));

        assertThatThrownBy(() -> tools.movePrefix(connectionId, "b", "logs/", "b", "archive/", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Copied 120 objects")
                .hasMessageContaining("AccessDenied")
                .hasMessageContaining("0 source objects were removed")
                .hasMessageNotContaining("sources are gone");
    }

    @Test
    void copyPrefixSaysTheSourcesAreUntouchedAfterAFailurePartwayThrough() {
        when(gateway.listPage(eq("b"), eq("archive/"), any(), anyInt(), any()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));
        when(s3Service.copyObjectsByPrefixPaged(any(), any(), anyInt(), any()))
                .thenThrow(new PartialPrefixCopyException(
                        120, 0, StorageException.service("AccessDenied", 403, "Access Denied", null)));

        assertThatThrownBy(() -> tools.copyPrefix(connectionId, "b", "logs/", "b", "archive/", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Their sources are untouched");
    }

    // --- delete_objects --------------------------------------------------------------------

    @Test
    void deleteObjectsRequiresFullScope() {
        authenticate(McpScope.WRITE);

        assertThatThrownBy(() -> tools.deleteObjects(connectionId, "b", List.of("a.txt")))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Replace and delete");

        verify(s3Service, never()).deleteObjects(any(), any(), any());
    }

    /** The gateway sends one DeleteObjects per call and S3 caps that at 1000, so a longer list is
     *  refused rather than half-deleted and reported as done. */
    @Test
    void deleteObjectsRefusesMoreKeysThanOneRequestCarries() {
        List<String> tooMany =
                IntStream.range(0, 1001).mapToObj("k%d"::formatted).toList();

        assertThatThrownBy(() -> tools.deleteObjects(connectionId, "b", tooMany))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("1001")
                .hasMessageContaining("delete_prefix");

        verify(s3Service, never()).deleteObjects(any(), any(), any());
    }

    @Test
    void deleteObjectsRefusesAnEmptyOrBlankKey() {
        assertThatThrownBy(() -> tools.deleteObjects(connectionId, "b", List.of()))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("at least one key");
        assertThatThrownBy(() -> tools.deleteObjects(connectionId, "b", List.of("a.txt", " ")))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("empty");

        verify(s3Service, never()).deleteObjects(any(), any(), any());
    }

    /** S3 answers a delete for a key that never existed exactly as it answers a real one, so the
     *  note must not claim objects were removed — same rule delete_object follows. */
    @Test
    void deleteObjectsReportsAnAcceptedRequestRatherThanADeletion() {
        when(s3Service.deleteObjects(gateway, "b", List.of("a.txt", "b.txt"))).thenReturn(List.of());

        var result = tools.deleteObjects(connectionId, "b", List.of("a.txt", "b.txt"));

        // "accepted", never "deleted": the field name is the assertion here.
        assertThat(result.accepted()).isEqualTo(2);
        assertThat(result.refused()).isZero();
        assertThat(result.note()).contains("accepted").contains("not proof");
    }

    @Test
    void deleteObjectsNamesTheKeysTheBackendRefused() {
        when(s3Service.deleteObjects(gateway, "b", List.of("a.txt", "locked.txt")))
                .thenReturn(List.of(new DeleteFailure("locked.txt", "AccessDenied", "Access Denied")));

        var result = tools.deleteObjects(connectionId, "b", List.of("a.txt", "locked.txt"));

        assertThat(result.accepted()).isEqualTo(1);
        assertThat(result.refused()).isEqualTo(1);
        assertThat(result.note())
                .contains("locked.txt")
                .contains("AccessDenied")
                .contains("still exist");
    }

    // --- set_object_metadata ---------------------------------------------------------------

    @Test
    void setObjectMetadataRequiresWriteScope() {
        authenticate(McpScope.READ);

        assertThatThrownBy(() -> tools.setObjectMetadata(connectionId, "b", "a.txt", Map.of("stage", "final"), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files");

        verify(s3Service, never()).mergeUserMetadata(any(), any(), any(), any(), any());
    }

    /** Rewriting the object to change nothing would still move its last-modified time. */
    /** A null name would NPE inside the merge and reach the model as "the request could not be
     *  completed" — a storage failure it would retry, for input it should fix. */
    @Test
    void setObjectMetadataRefusesABlankNameInRemove() {
        assertThatThrownBy(() -> tools.setObjectMetadata(
                        connectionId, "b", "a.txt", null, java.util.Arrays.asList("stage", null)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("remove is empty");

        verify(s3Service, never()).mergeUserMetadata(any(), any(), any(), any(), any());
    }

    @Test
    void setObjectMetadataRefusesACallThatNamesNothing() {
        assertThatThrownBy(() -> tools.setObjectMetadata(connectionId, "b", "a.txt", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Nothing to change");

        verify(s3Service, never()).mergeUserMetadata(any(), any(), any(), any(), any());
    }

    /** Refused as an McpToolException, not the service's 400: a ResponseStatusException with a
     *  non-404 status is relayed to the model as "the request could not be completed". */
    @Test
    void setObjectMetadataRefusesAnEntryThatCannotBeStored() {
        assertThatThrownBy(() -> tools.setObjectMetadata(connectionId, "b", "a.txt", Map.of("not a token", "x"), null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("cannot be stored")
                .hasMessageContaining("not a token");

        verify(s3Service, never()).mergeUserMetadata(any(), any(), any(), any(), any());
    }

    @Test
    void setObjectMetadataAcceptsMetadataOnlyTheSignedFormWouldPushOverTheCeiling() {
        Map<String, String> userMetadata = Map.of("note", "é".repeat(900));
        when(s3Service.mergeUserMetadata(gateway, "b", "a.txt", userMetadata, null))
                .thenReturn(new ObjectMeta(Map.of(), userMetadata, null));

        tools.setObjectMetadata(connectionId, "b", "a.txt", userMetadata, null);

        verify(s3Service).mergeUserMetadata(gateway, "b", "a.txt", userMetadata, null);
    }

    /** Only what is being written is checked. An entry the object already carries goes through the
     *  merge untouched, or a value stored before these rules existed makes the object uneditable. */
    @Test
    void setObjectMetadataAnswersWithWhatTheObjectCarriesAfterwards() {
        when(s3Service.mergeUserMetadata(gateway, "b", "a.txt", Map.of("stage", "final"), List.of("draft-of")))
                .thenReturn(new ObjectMeta(Map.of("Content-Type", "text/plain"), Map.of("stage", "final"), null));

        var result = tools.setObjectMetadata(connectionId, "b", "a.txt", Map.of("stage", "final"), List.of("draft-of"));

        assertThat(result.key()).isEqualTo("a.txt");
        assertThat(result.contentType()).isEqualTo("text/plain");
        assertThat(result.userMetadata()).containsExactly(Map.entry("stage", "final"));
    }

    // --- link lifetime ---------------------------------------------------------------------

    @Test
    void createUploadLinkUsesTheDefaultLifetimeWhenNoneIsAskedFor() {
        tools.createUploadLink(connectionId, "b", "a.txt", null, null, null, null, null, null, true, null);

        verify(s3Service).presignUpload(eq(gateway), eq("b"), eq("a.txt"), eq(15), anyBoolean(), any());
    }

    /** Clamped rather than refused, and McpLink reports what the URL actually got — so the model
     *  cannot tell the user it has a day. */
    @Test
    void createUploadLinkClampsALifetimeOutsideTheAllowedRange() {
        tools.createUploadLink(connectionId, "b", "a.txt", null, null, null, null, null, null, true, 1440);
        tools.createUploadLink(connectionId, "b", "c.txt", null, null, null, null, null, null, true, 0);

        verify(s3Service).presignUpload(eq(gateway), eq("b"), eq("a.txt"), eq(60), anyBoolean(), any());
        verify(s3Service).presignUpload(eq(gateway), eq("b"), eq("c.txt"), eq(1), anyBoolean(), any());
    }

    /** One access resolution per tool call: resolving twice costs a discarded S3 client. */
    private void verifyTheConnectionWasResolvedOnce() {
        verify(connectionShareService, times(1)).resolveAccess(any(User.class), any(UUID.class));
    }

    private void authenticate(McpScope scope) {
        McpTestSecurityContext.authenticate(1L, scope);
    }
}
