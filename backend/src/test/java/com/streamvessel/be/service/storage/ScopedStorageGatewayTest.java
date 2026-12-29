package com.streamvessel.be.service.storage;

import static com.streamvessel.be.service.storage.OwnerAccountRefusals.ARN_REFUSAL;
import static com.streamvessel.be.service.storage.OwnerAccountRefusals.MASKED_REFUSAL;
import static com.streamvessel.be.service.storage.OwnerAccountRefusals.refusal;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.util.BucketPath;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class ScopedStorageGatewayTest {

    private static final String BUCKET = "shared-bucket";

    private final StorageGateway delegate = mock(StorageGateway.class);

    private ScopedStorageGateway gatewayFor(ShareScope... scopes) {
        return new ScopedStorageGateway(delegate, new Grant(List.of(scopes)));
    }

    private static ShareScope scope(String bucket, String prefix, SharePermission permission) {
        return new ShareScope(bucket, prefix, permission);
    }

    private static void assertForbidden(ThrowingCallable call) {
        assertThatThrownBy(call)
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
    }

    // --- prefix boundary -------------------------------------------------------------------

    @Test
    void keyInsideTheScope_isAllowed() {
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));

        gateway.getObject(BUCKET, "projects/alpha/clip.mp4");

        verify(delegate).getObject(BUCKET, "projects/alpha/clip.mp4");
    }

    @Test
    void siblingPrefixSharingALiteralPrefix_isDenied() {
        // "projects/alpha" must not reach "projects/alpha-secret" — the normalising trailing
        // slash is the whole defence here.
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));

        assertForbidden(() -> gateway.getObject(BUCKET, "projects/alpha-secret/leak.mp4"));
        verify(delegate, never()).getObject(anyString(), anyString());
    }

    @Test
    void otherBucketOnTheSameConnection_isDenied() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.FULL));

        assertForbidden(() -> gateway.getObject("private-bucket", "anything"));
    }

    @Test
    void emptyBucketScope_reachesEveryBucket() {
        var gateway = gatewayFor(scope("", "", SharePermission.READ));

        gateway.getObject("any-bucket", "any/key");

        verify(delegate).getObject("any-bucket", "any/key");
    }

    // --- permission levels -----------------------------------------------------------------

    @Test
    void readScope_cannotUploadOrDelete() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.READ));
        var attributes = new ObjectAttributes("text/plain", null, null, null, null, Map.of());

        assertForbidden(() -> gateway.putObject(BUCKET, "k", new ByteArrayInputStream(new byte[0]), attributes, 0));
        assertForbidden(() -> gateway.deleteObject(BUCKET, "k"));
        assertForbidden(() -> gateway.presignPut(BUCKET, "k", 10));
    }

    @Test
    void readScope_refusesAConditionalWriteToo() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.READ));

        assertForbidden(() -> gateway.putObject(
                BUCKET, "k", new ByteArrayInputStream(new byte[0]), ObjectAttributes.NONE, 0, "\"v1\""));
        verify(delegate, never()).putObject(any(), any(), any(), any(), anyLong(), any());
    }

    @Test
    void writeScope_passesTheETagToMatchAndTheNewETagThrough() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.WRITE));
        var content = new ByteArrayInputStream(new byte[0]);
        when(delegate.putObject(BUCKET, "k", content, ObjectAttributes.NONE, 0, "\"v1\""))
                .thenReturn("\"v2\"");

        assertThat(gateway.putObject(BUCKET, "k", content, ObjectAttributes.NONE, 0, "\"v1\""))
                .isEqualTo("\"v2\"");
        verify(delegate).putObject(BUCKET, "k", content, ObjectAttributes.NONE, 0, "\"v1\"");
    }

    @Test
    void writeScope_uploadsButCannotDelete() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.WRITE));

        gateway.presignPut(BUCKET, "k", 10);
        gateway.replaceObjectMetadata(BUCKET, "k", Map.of(), Map.of(), null);

        verify(delegate).presignPut(BUCKET, "k", 10);
        assertForbidden(() -> gateway.deleteObject(BUCKET, "k"));
    }

    /** The attribute-carrying overload the MCP upload link uses, likewise. */
    @Test
    void attributedPresignPut_isRefusedOutsideTheScopeAndDelegatedInsideIt() {
        ScopedStorageGateway gateway = gatewayFor(scope(BUCKET, "in/", SharePermission.WRITE));

        assertForbidden(() -> gateway.presignPut(BUCKET, "out/k", 5, false, ObjectAttributes.NONE));

        gateway.presignPut(BUCKET, "in/k", 5, false, ObjectAttributes.NONE);
        verify(delegate).presignPut(BUCKET, "in/k", 5, false, ObjectAttributes.NONE);
    }

    /** The conditional overload log ingest uses is held to the same boundary as the plain one. */
    @Test
    void conditionalPresignPut_isRefusedOutsideTheScopeAndDelegatedInsideIt() {
        ScopedStorageGateway gateway = gatewayFor(scope(BUCKET, "logs/agent-1/", SharePermission.FULL));

        assertForbidden(() -> gateway.presignPut(BUCKET, "logs/agent-2/x.log.gz", 5, true));
        assertForbidden(() -> gateway.presignPut(BUCKET, "logs/agent-1-sibling/x.log.gz", 5, true));

        gateway.presignPut(BUCKET, "logs/agent-1/i/x.log.gz", 5, true);
        verify(delegate).presignPut(BUCKET, "logs/agent-1/i/x.log.gz", 5, true, ObjectAttributes.NONE);
    }

    @Test
    void fullScope_deletes() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.FULL));

        gateway.deleteObject(BUCKET, "k");

        verify(delegate).deleteObject(BUCKET, "k");
    }

    @Test
    void overlappingScopes_resolveToTheMostPermissive() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.READ), scope(BUCKET, "drop", SharePermission.FULL));

        gateway.deleteObject(BUCKET, "drop/old.mp4");

        verify(delegate).deleteObject(BUCKET, "drop/old.mp4");
        assertForbidden(() -> gateway.deleteObject(BUCKET, "keep/old.mp4"));
    }

    // --- multi-key and multi-target operations ----------------------------------------------

    @Test
    void batchDelete_deniesWhenAnySingleKeyEscapesTheScope() {
        var gateway = gatewayFor(scope(BUCKET, "drop", SharePermission.FULL));

        assertForbidden(() -> gateway.deleteObjects(BUCKET, List.of("drop/a", "keep/b")));
        verify(delegate, never()).bulkDelete(anyString(), any());
    }

    @Test
    void bulkDelete_deniesWhenAnySingleKeyEscapesTheScope() {
        var gateway = gatewayFor(scope(BUCKET, "drop", SharePermission.FULL));

        assertForbidden(() -> gateway.bulkDelete(BUCKET, List.of("drop/a", "keep/b")));
        verify(delegate, never()).bulkDelete(anyString(), any());
    }

    @Test
    void copy_checksSourceForReadAndDestinationForWrite() {
        var gateway =
                gatewayFor(scope(BUCKET, "in", SharePermission.READ), scope(BUCKET, "out", SharePermission.WRITE));

        gateway.copyObject(BUCKET, "in/a.mp4", BUCKET, "out/a.mp4");
        verify(delegate).copyObject(BUCKET, "in/a.mp4", BUCKET, "out/a.mp4");

        // Reversed: the read-only scope is not a legal destination.
        assertForbidden(() -> gateway.copyObject(BUCKET, "out/a.mp4", BUCKET, "in/a.mp4"));
    }

    @Test
    void copyWithStorageClass_checksSourceForReadAndDestinationForWrite() {
        var gateway =
                gatewayFor(scope(BUCKET, "in", SharePermission.READ), scope(BUCKET, "out", SharePermission.WRITE));

        gateway.copyObject(BUCKET, "in/a.mp4", BUCKET, "out/a.mp4", "STANDARD_IA", null);
        verify(delegate).copyObject(BUCKET, "in/a.mp4", BUCKET, "out/a.mp4", "STANDARD_IA", null);

        // Reversed: the read-only scope is not a legal destination.
        assertForbidden(() -> gateway.copyObject(BUCKET, "out/a.mp4", BUCKET, "in/a.mp4", "STANDARD_IA", null));
    }

    @Test
    void uploadPartCopy_checksSourceForReadAndDestinationForWrite() {
        var gateway =
                gatewayFor(scope(BUCKET, "in", SharePermission.READ), scope(BUCKET, "out", SharePermission.WRITE));

        gateway.uploadPartCopy(BUCKET, "out/a.mp4", "upload-1", 1, BUCKET, "in/a.mp4", 0, 15);
        verify(delegate).uploadPartCopy(BUCKET, "out/a.mp4", "upload-1", 1, BUCKET, "in/a.mp4", 0, 15, null);

        // Reversed: the read-only scope is not a legal destination, and the write-only scope is not a legal source.
        assertForbidden(() -> gateway.uploadPartCopy(BUCKET, "in/a.mp4", "upload-1", 1, BUCKET, "out/a.mp4", 0, 15));

        // Neither check alone is enough: a grant covering only the source, or only the destination,
        // still refuses — proving the other check was not silently dropped.
        var sourceOnly = gatewayFor(scope(BUCKET, "in", SharePermission.READ));
        assertForbidden(() -> sourceOnly.uploadPartCopy(BUCKET, "out/a.mp4", "upload-1", 1, BUCKET, "in/a.mp4", 0, 15));

        var destinationOnly = gatewayFor(scope(BUCKET, "out", SharePermission.WRITE));
        assertForbidden(
                () -> destinationOnly.uploadPartCopy(BUCKET, "out/a.mp4", "upload-1", 1, BUCKET, "in/a.mp4", 0, 15));
    }

    // --- listing ----------------------------------------------------------------------------

    @Test
    void listingBelowTheScope_isDelegated() {
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));
        var listing = new ObjectPage(List.of(), List.of(), null);
        when(delegate.listPage(BUCKET, "projects/alpha/sub/", "/", 100, null)).thenReturn(listing);

        assertThat(gateway.listPage(BUCKET, "projects/alpha/sub/", "/", 100, null))
                .isSameAs(listing);
    }

    @Test
    void listingAboveTheScope_showsOnlyTheFolderLeadingToIt() {
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));

        ObjectPage atRoot = gateway.listPage(BUCKET, "", "/", 100, null);
        assertThat(atRoot.commonPrefixes()).containsExactly("projects/");
        assertThat(atRoot.objects()).isEmpty();
        assertThat(atRoot.nextContinuationToken()).isNull();
        assertThat(gateway.listPage(BUCKET, "projects/", "/", 100, null).commonPrefixes())
                .containsExactly("projects/alpha/");
        verify(delegate, never()).listPage(anyString(), anyString(), any(), anyInt(), any());
    }

    @Test
    void twoScopesUnderOneParent_rollUpToASingleFolder() {
        var gateway = gatewayFor(
                scope(BUCKET, "projects/alpha", SharePermission.READ),
                scope(BUCKET, "projects/beta", SharePermission.READ));

        assertThat(gateway.listPage(BUCKET, "", "/", 100, null).commonPrefixes())
                .containsExactly("projects/");
        assertThat(gateway.listPage(BUCKET, "projects/", "/", 100, null).commonPrefixes())
                .containsExactly("projects/alpha/", "projects/beta/");
    }

    @Test
    void aNullPrefixIsTreatedAsTheWholeBucket() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.READ));

        gateway.listPage(BUCKET, null, null, 100, null);

        verify(delegate).listPage(BUCKET, "", null, 100, null);
    }

    @Test
    void listingAboveTheScopeWithoutADelimiter_isDenied() {
        // A flat listing asks for objects, and none above the grant are visible.
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));

        assertForbidden(() -> gateway.listPage(BUCKET, "", null, 100, null));
    }

    @Test
    void aFolderNamedWithoutItsTrailingSlash_isCanonicalisedBeforeDelegating() {
        // S3 prefix matching is literal: passing "projects/alpha" straight through would also
        // return objects under "projects/alpha-secret/".
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));

        gateway.listPage(BUCKET, "projects/alpha", null, 100, "token");
        gateway.listKeys(BUCKET, "projects/alpha");

        verify(delegate).listPage(BUCKET, "projects/alpha/", null, 100, "token");
        verify(delegate).listKeys(BUCKET, "projects/alpha/");
    }

    @Test
    void aPartialNameInsideTheScope_isPassedThroughUnchanged() {
        // Prefix search below the grant still works — only the scope boundary is canonicalised.
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));

        gateway.listPage(BUCKET, "projects/alpha/vid", null, 100, null);

        verify(delegate).listPage(BUCKET, "projects/alpha/vid", null, 100, null);
    }

    @Test
    void listingASiblingOfTheScope_isDenied() {
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));

        assertForbidden(() -> gateway.listPage(BUCKET, "projects/alpha-secret/", "/", 100, null));
    }

    @Test
    void listBuckets_isNarrowedToGrantedBuckets() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.READ));
        when(delegate.listBuckets())
                .thenReturn(List.of(new BucketInfo(BUCKET, new Date()), new BucketInfo("private-bucket", new Date())));

        assertThat(gateway.listBuckets()).extracting(BucketInfo::name).containsExactly(BUCKET);
    }

    @Test
    void listBuckets_isUnfilteredWhenTheWholeConnectionIsShared() {
        var gateway = gatewayFor(scope("", "", SharePermission.READ));
        when(delegate.listBuckets())
                .thenReturn(List.of(new BucketInfo("a", new Date()), new BucketInfo("b", new Date())));

        assertThat(gateway.listBuckets()).extracting(BucketInfo::name).containsExactly("a", "b");
    }

    // --- presign lifetime and CORS ------------------------------------------------------------

    @Test
    void presignLifetime_isCappedSoRevocationCannotBeOutlivedByAWeek() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.WRITE));

        gateway.presignGet(BUCKET, "k", 60 * 24 * 7, null, null);
        gateway.presignPut(BUCKET, "k", 60 * 24 * 7);

        verify(delegate).presignGet(eq(BUCKET), eq("k"), eq(ScopedStorageGateway.MAX_PRESIGN_MINUTES), any(), any());
        verify(delegate).presignPut(BUCKET, "k", ScopedStorageGateway.MAX_PRESIGN_MINUTES);
    }

    @Test
    void presignLifetime_shorterThanTheCapIsLeftAlone() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.READ));

        gateway.presignGet(BUCKET, "k", 5, null, null);

        verify(delegate).presignGet(eq(BUCKET), eq("k"), eq(5), any(), any());
    }

    @Test
    void aRecipientNeverWritesCors() {
        var gateway = gatewayFor(scope("", "", SharePermission.FULL));

        assertForbidden(() -> gateway.putCorsRules(BUCKET, List.of()));
        verify(delegate, never()).putCorsRules(anyString(), any());
    }

    @Test
    void aRecipientReadsCorsOnTheBucketTheyWereGranted() {
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));

        gateway.getCorsRules(BUCKET);

        verify(delegate).getCorsRules(BUCKET);
    }

    @Test
    void aWholeConnectionShareReadsCorsOnEveryBucket() {
        var gateway = gatewayFor(scope("", "", SharePermission.READ));

        gateway.getCorsRules("any-bucket");

        verify(delegate).getCorsRules("any-bucket");
    }

    @Test
    void aRecipientCannotReadCorsBesideTheirGrant() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.FULL));

        assertForbidden(() -> gateway.getCorsRules("other-bucket"));
        assertForbidden(() -> new ScopedStorageGateway(delegate, Grant.NONE).getCorsRules(BUCKET));
        verify(delegate, never()).getCorsRules(anyString());
    }

    @Test
    void anEmptyGrantAllowsNothing() {
        var gateway = new ScopedStorageGateway(delegate, Grant.NONE);

        assertForbidden(() -> gateway.getObject(BUCKET, "k"));
        assertForbidden(() -> gateway.listPage(BUCKET, "", "/", 100, null));
        assertThat(gateway.listBuckets()).isEmpty();
    }

    @Test
    void responseOverridesArePassedThroughUntouched() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.READ));

        gateway.presignGet(BUCKET, "k", 10, "attachment; filename=x", "image/png");

        verify(delegate).presignGet(BUCKET, "k", 10, "attachment; filename=x", "image/png");
    }

    @Test
    void metadataReadIsReadAndMetadataWriteIsWrite() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.READ));
        when(delegate.getObjectMetadata(BUCKET, "k")).thenReturn(new ObjectMeta(Map.of(), Map.of(), null));

        assertThat(gateway.getObjectMetadata(BUCKET, "k")).isNotNull();
        assertForbidden(() -> gateway.replaceObjectMetadata(BUCKET, "k", Map.of(), Map.of(), null));
    }

    /** A listing that answers one key's class is a fact about that key, like its HEAD. */
    @Test
    void listedStorageClassNeedsOpenAtTheKeyAndAShareAtReadMayNotChangeIt() {
        var gateway = gatewayFor(scope(BUCKET, "reports/", SharePermission.READ));
        when(delegate.listedStorageClass(BUCKET, "reports/a.pdf")).thenReturn("STANDARD");

        assertThat(gateway.listedStorageClass(BUCKET, "reports/a.pdf")).isEqualTo("STANDARD");
        assertForbidden(() -> gateway.listedStorageClass(BUCKET, "other/a.pdf"));
        assertForbidden(
                () -> gateway.copyObject(BUCKET, "reports/a.pdf", BUCKET, "reports/a.pdf", "STANDARD_IA", "\"e1\""));
        assertForbidden(() -> holding(WRITE_ONLY).listedStorageClass(BUCKET, "k"));
    }

    @Test
    void aCompletionPinnedToARevisionNeedsReplace() {
        assertForbidden(() -> holding(WRITE_ONLY).completeMultipartUpload(BUCKET, "big.bin", "u", PARTS, "\"e1\""));
        verifyNoInteractions(delegate);
    }

    @Test
    void listKeysFollowsListingRules() {
        var gateway = gatewayFor(scope(BUCKET, "drop", SharePermission.FULL));
        when(delegate.listKeys(BUCKET, "drop/")).thenReturn(List.of("drop/a"));

        assertThat(gateway.listKeys(BUCKET, "drop/")).containsExactly("drop/a");
        assertForbidden(() -> gateway.listKeys(BUCKET, "keep/"));
    }

    @Test
    void doesObjectExistNeedsRead() {
        var gateway = gatewayFor(scope(BUCKET, "in", SharePermission.READ));
        when(delegate.doesObjectExist(BUCKET, "in/a")).thenReturn(true);

        assertThat(gateway.doesObjectExist(BUCKET, "in/a")).isTrue();
        assertForbidden(() -> gateway.doesObjectExist(BUCKET, "out/a"));
    }

    @Test
    void presignGetOutsideTheScopeIsDenied() {
        var gateway = gatewayFor(scope(BUCKET, "in", SharePermission.FULL));

        assertForbidden(() -> gateway.presignGet(BUCKET, "out/a", 10, null, null));
        verify(delegate, never()).presignGet(anyString(), anyString(), anyInt(), any(), any());
    }

    // --- multipart upload ----------------------------------------------------------------------

    /** The metadata is non-empty so that a decorator swallowing it fails here too: the scope decides
     *  where the upload may land, not what it carries. */
    @Test
    void multipartUploadNeedsWriteAtTheDestinationKey() {
        var gateway = gatewayFor(scope(BUCKET, "in", SharePermission.WRITE));
        Map<String, String> metadata = Map.of("copied-from", "conn-a");
        var attributes = new ObjectAttributes("video/mp4", null, null, null, null, metadata);
        when(delegate.createMultipartUpload(BUCKET, "in/big.mp4", attributes)).thenReturn("upload-1");

        assertThat(gateway.createMultipartUpload(BUCKET, "in/big.mp4", attributes))
                .isEqualTo("upload-1");

        assertForbidden(() -> gateway.createMultipartUpload(BUCKET, "out/big.mp4", attributes));
        assertForbidden(() -> gateway.presignUploadPart(BUCKET, "out/big.mp4", "upload-1", 1, 60));
        assertForbidden(() -> gateway.uploadPart(BUCKET, "out/big.mp4", "upload-1", 1, new byte[0]));
        assertForbidden(() -> gateway.completeMultipartUpload(BUCKET, "out/big.mp4", "upload-1", List.of()));
        assertForbidden(() -> gateway.abortMultipartUpload(BUCKET, "out/big.mp4", "upload-1"));
    }

    @Test
    void aReadOnlyRecipientCannotOpenAMultipartUpload() {
        var gateway = gatewayFor(scope(BUCKET, "in", SharePermission.READ));

        var attributes = new ObjectAttributes("video/mp4", null, null, null, null, Map.of());
        assertForbidden(() -> gateway.createMultipartUpload(BUCKET, "in/big.mp4", attributes));
        assertForbidden(() -> gateway.presignUploadPart(BUCKET, "in/big.mp4", "upload-1", 1, 60));
        verify(delegate, never()).createMultipartUpload(anyString(), anyString(), any());
    }

    /** Abort discards the caller's own in-flight upload and cannot touch a stored object, so
     *  demanding FULL would leave a WRITE recipient paying for parts they cannot remove. */
    @Test
    void abortNeedsOnlyWrite() {
        var gateway = gatewayFor(scope(BUCKET, "in", SharePermission.WRITE));

        gateway.abortMultipartUpload(BUCKET, "in/big.mp4", "upload-1");

        verify(delegate).abortMultipartUpload(BUCKET, "in/big.mp4", "upload-1");
    }

    @Test
    void partUrlsAreCappedLikeEveryOtherPresign() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.WRITE));

        gateway.presignUploadPart(BUCKET, "k", "upload-1", 7, 12 * 60);

        verify(delegate).presignUploadPart(BUCKET, "k", "upload-1", 7, ScopedStorageGateway.MAX_PRESIGN_MINUTES);
    }

    @Test
    void aPartUrlOfACallerWhoMayNotReplaceWritesThatPartOnly() {
        var gateway = gatewayFor(scope(BUCKET, "in", SharePermission.WRITE_ONLY));

        gateway.presignUploadPart(BUCKET, "in/k", "upload-1", 7, 12 * 60);

        verify(delegate).presignPartOfNewFile(BUCKET, "in/k", "upload-1", 7, ScopedStorageGateway.MAX_PRESIGN_MINUTES);
        verify(delegate, never()).presignUploadPart(anyString(), anyString(), anyString(), anyInt(), anyInt());
    }

    // --- ranged reads and paged listing ---------------------------------------------------------

    @Test
    void rangedReadNeedsReadAtTheKey() {
        var gateway = gatewayFor(scope(BUCKET, "in", SharePermission.READ));

        gateway.getObjectRange(BUCKET, "in/a", 0, 255);

        verify(delegate).getObjectRange(BUCKET, "in/a", 0, 255);
        assertForbidden(() -> gateway.getObjectRange(BUCKET, "out/a", 0, 255));
    }

    /** READ over the whole prefix and WRITE over part of it, so the provider is legitimately
     *  asked for the wide prefix. */
    @Test
    void unfinishedUploadsAreFilteredPerKeyWhenTheGrantCoversOnlyPartOfThePrefix() {
        var gateway = gatewayFor(
                scope(BUCKET, "logs", SharePermission.READ), scope(BUCKET, "logs/app", SharePermission.WRITE));
        when(delegate.listMultipartUploads(eq(BUCKET), eq("logs/"), anyInt(), isNull(), isNull()))
                .thenReturn(page(
                        new MultipartUploadSummary("logs/app/mine.bin", "u1", null),
                        new MultipartUploadSummary("logs/other/theirs.bin", "u2", null)));

        var uploads = gateway.listMultipartUploads(BUCKET, "logs/", 50).uploads();

        assertThat(uploads).extracting(MultipartUploadSummary::key).containsExactly("logs/app/mine.bin");
    }

    /** An Upload only person sees nothing in the folder, unfinished uploads included. */
    @Test
    void unfinishedUploadsInAnUploadOnlyFolderAreHidden() {
        var gateway = gatewayFor(scope(BUCKET, "drop", SharePermission.WRITE_ONLY));
        when(delegate.listMultipartUploads(eq(BUCKET), eq("drop/"), anyInt(), isNull(), isNull()))
                .thenReturn(page(new MultipartUploadSummary("drop/owners.bin", "u1", null)));

        assertThat(gateway.listMultipartUploads(BUCKET, "drop/", 50).uploads()).isEmpty();
    }

    @Test
    void unfinishedUploadsAboveTheGrantAreFilteredRatherThanRefused() {
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.WRITE));
        when(delegate.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenReturn(page(
                        new MultipartUploadSummary("projects/alpha/mine.bin", "u1", null),
                        new MultipartUploadSummary("elsewhere/theirs.bin", "u2", null)));

        assertThat(gateway.listMultipartUploads(BUCKET, "", 50).uploads())
                .extracting(MultipartUploadSummary::key)
                .containsExactly("projects/alpha/mine.bin");
    }

    /** Above the grant is listed; beside it is still refused. */
    @Test
    void unfinishedUploadsBesideTheGrantAreRefused() {
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.WRITE));

        assertForbidden(() -> gateway.listMultipartUploads(BUCKET, "projects/alpha-secret/", 50));
    }

    /** WRITE, matching abort. */
    @Test
    void unfinishedUploadsAreHiddenFromAReadOnlyGrant() {
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));
        when(delegate.listMultipartUploads(eq(BUCKET), eq("projects/alpha/"), anyInt(), isNull(), isNull()))
                .thenReturn(page(new MultipartUploadSummary("projects/alpha/mine.bin", "u1", null)));

        assertThat(gateway.listMultipartUploads(BUCKET, "projects/alpha", 50).uploads())
                .isEmpty();
    }

    @Test
    void unfinishedUploadsCarryTheProvidersTruncationThroughTheFilter() {
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));
        when(delegate.listMultipartUploads(eq(BUCKET), eq("projects/alpha/"), anyInt(), isNull(), isNull()))
                .thenReturn(new MultipartUploadPage(
                        List.of(new MultipartUploadSummary("projects/alpha/mine.bin", "u1", null)), true));

        var page = gateway.listMultipartUploads(BUCKET, "projects/alpha", 50);

        assertThat(page.uploads()).isEmpty();
        assertThat(page.truncated()).isTrue();
    }

    /** A page the filter empties is still a page with a successor: the drain in S3Service reads a
     *  truncated page with no markers as the end, so dropping them here would stop a scoped
     *  listing at its first page. */
    @Test
    void unfinishedUploadsCarryTheProvidersMarkersThroughAnEmptiedFilter() {
        var gateway = gatewayFor(scope(BUCKET, "projects/alpha", SharePermission.READ));
        when(delegate.listMultipartUploads(eq(BUCKET), eq("projects/alpha/"), anyInt(), isNull(), isNull()))
                .thenReturn(new MultipartUploadPage(
                        List.of(new MultipartUploadSummary("projects/alpha/mine.bin", "u1", null)),
                        true,
                        "projects/alpha/mine.bin",
                        "u1"));

        var page = gateway.listMultipartUploads(BUCKET, "projects/alpha", 50);

        assertThat(page.uploads()).isEmpty();
        assertThat(page.truncated()).isTrue();
        assertThat(page.nextKeyMarker()).isEqualTo("projects/alpha/mine.bin");
        assertThat(page.nextUploadIdMarker()).isEqualTo("u1");
    }

    @Test
    void unfinishedUploadsPassTheCallersMarkersToTheProvider() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.WRITE));
        when(delegate.listMultipartUploads(BUCKET, "", 50, "k", "u"))
                .thenReturn(new MultipartUploadPage(List.of(), true, "next-k", "next-u"));

        var page = gateway.listMultipartUploads(BUCKET, "", 50, "k", "u");

        assertThat(page.truncated()).isTrue();
        assertThat(page.nextKeyMarker()).isEqualTo("next-k");
        assertThat(page.nextUploadIdMarker()).isEqualTo("next-u");
        verify(delegate).listMultipartUploads(BUCKET, "", 50, "k", "u");
    }

    private static MultipartUploadPage page(MultipartUploadSummary... uploads) {
        return new MultipartUploadPage(List.of(uploads), false);
    }

    // --- an owner's own connection scope --------------------------------------------------------

    /**
     * A caller that tells a user how long a link lasts has to ask the gateway, not its own config:
     * a share's URL is capped whatever was requested, and reporting the requested value would
     * promise a URL that is already dead.
     */
    @Test
    void aShareReportsTheCappedLifetimeNotTheRequestedOne() {
        reportsWhatItIsAsked();
        assertThat(gatewayFor(scope("bucket", "", SharePermission.READ)).effectivePresignMinutes(7 * 24 * 60))
                .isEqualTo(60);
        assertThat(gatewayFor(scope("bucket", "", SharePermission.READ)).effectivePresignMinutes(15))
                .isEqualTo(15);
    }

    /** An owner's own scope carries no ceiling, so nothing is capped. */
    @Test
    void anOwnConnectionReportsTheRequestedLifetime() {
        reportsWhatItIsAsked();
        assertThat(ownConnectionScopedTo("bucket/").effectivePresignMinutes(7 * 24 * 60))
                .isEqualTo(7 * 24 * 60);
    }

    /** The connection's own ceiling, which a role session lowers, is the delegate's to report. */
    @Test
    void theDelegatesOwnCeilingIsKept() {
        when(delegate.effectivePresignMinutes(anyInt())).thenReturn(30);

        assertThat(ownConnectionScopedTo("bucket/").effectivePresignMinutes(180))
                .isEqualTo(30);
        assertThat(gatewayFor(scope("bucket", "", SharePermission.READ)).effectivePresignMinutes(180))
                .isEqualTo(30);
    }

    private void reportsWhatItIsAsked() {
        when(delegate.effectivePresignMinutes(anyInt())).thenAnswer(call -> call.getArgument(0));
    }

    private ScopedStorageGateway ownConnectionScopedTo(String bucketPath) {
        return new ScopedStorageGateway(
                delegate, Grant.ofConnectionScope(BucketPath.parse(bucketPath)), ScopedStorageGateway.Caller.OWNER);
    }

    private static void assertOutOfScope(ThrowingCallable call) {
        assertForbidden(call);
        assertThatThrownBy(call).hasMessageContaining(ScopedStorageGateway.OUT_OF_SCOPE);
    }

    @Test
    void anOwnersScopeStopsAKeyOutsideItsPrefix() {
        var gateway = ownConnectionScopedTo("mybucket/team/");

        gateway.getObject("mybucket", "team/clip.mp4");

        verify(delegate).getObject("mybucket", "team/clip.mp4");
        assertOutOfScope(() -> gateway.getObject("mybucket", "elsewhere/clip.mp4"));
    }

    @Test
    void anOwnersScopeStopsAnotherBucketOnTheSameCredentials() {
        var gateway = ownConnectionScopedTo("mybucket/team/");

        assertOutOfScope(() -> gateway.getObject("other-bucket", "team/clip.mp4"));
        verify(delegate, never()).getObject(anyString(), anyString());
    }

    /**
     * The cap exists because a share can be revoked out from under a URL already handed out. An
     * owner cannot revoke their own scope from anyone else, so capping here would silently shorten
     * links that work today on the same connection unscoped.
     */
    @Test
    void anOwnersPresignLifetimeIsNotCappedLikeARecipients() {
        var gateway = ownConnectionScopedTo("mybucket/team/");

        gateway.presignGet("mybucket", "team/k", 60 * 24 * 7, null, null);

        verify(delegate).presignGet(eq("mybucket"), eq("team/k"), eq(60 * 24 * 7), any(), any());
    }

    /** Without CORS on its one bucket a scoped connection could not upload at all from a browser. */
    @Test
    void anOwnerStillConfiguresCorsOnTheScopedBucket() {
        var gateway = ownConnectionScopedTo("mybucket/team/");

        gateway.putCorsRules("mybucket", List.of());

        verify(delegate).putCorsRules("mybucket", List.of());
        assertOutOfScope(() -> gateway.putCorsRules("other-bucket", List.of()));
    }

    @Test
    void anOwnersScopeReadsCorsOnlyOnTheScopedBucket() {
        var gateway = ownConnectionScopedTo("mybucket/team/");

        gateway.getCorsRules("mybucket");

        verify(delegate).getCorsRules("mybucket");
        assertOutOfScope(() -> gateway.getCorsRules("other-bucket"));
    }

    /** Versioning changes the whole bucket, so a scope on a folder in it may not set it. */
    @Test
    void anOwnerSetsVersioningOnlyWhenTheScopeIsTheWholeBucket() {
        var wholeBucket = ownConnectionScopedTo("mybucket/");

        wholeBucket.setBucketVersioning("mybucket", true);
        wholeBucket.expireNoncurrentVersions("mybucket", "rule", 30);

        verify(delegate).setBucketVersioning("mybucket", true);
        verify(delegate).expireNoncurrentVersions("mybucket", "rule", 30);
        assertOutOfScope(() -> wholeBucket.setBucketVersioning("other-bucket", true));
        var folder = ownConnectionScopedTo("mybucket/team/");
        assertOutOfScope(() -> folder.setBucketVersioning("mybucket", true));
        assertOutOfScope(() -> folder.expireNoncurrentVersions("mybucket", "rule", 30));
    }

    @Test
    void aRecipientReadsVersioningButCannotSetIt() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.FULL));

        gateway.getBucketVersioning(BUCKET);

        verify(delegate).getBucketVersioning(BUCKET);
        assertForbidden(() -> gateway.setBucketVersioning(BUCKET, true));
        assertForbidden(() -> gateway.expireNoncurrentVersions(BUCKET, "rule", 30));
        verify(delegate, never()).setBucketVersioning(anyString(), anyBoolean());
    }

    @Test
    void aRecipientStillCannotConfigureCorsOnTheBucketTheyWereGranted() {
        var gateway = gatewayFor(scope(BUCKET, "", SharePermission.FULL));

        assertForbidden(() -> gateway.putCorsRules(BUCKET, List.of()));
        verify(delegate, never()).putCorsRules(anyString(), any());
    }

    /** The bucket picker asks this; a scoped connection must not see the rest of the account. */
    @Test
    void listingBucketsUnderAnOwnersScopeShowsOnlyTheScopedOne() {
        var gateway = ownConnectionScopedTo("mybucket/team/");
        when(delegate.listBuckets())
                .thenReturn(List.of(new BucketInfo("mybucket", null), new BucketInfo("other-bucket", null)));

        assertThat(gateway.listBuckets()).extracting(BucketInfo::name).containsExactly("mybucket");
    }

    /**
     * A share on a connection that is itself scoped stacks the two, and what a row claims must
     * still be what the stack allows — otherwise the recipient is badged FULL on a row the inner
     * narrowing will refuse. Reachable while {@code share()} does not clamp a grant to the
     * connection's own scope.
     */
    @Test
    void aShareOnAScopedConnectionReportsWhatTheInnerScopeAllows() {
        when(delegate.permissionAt(anyString(), anyString())).thenReturn(SharePermission.FULL);
        var connectionScoped = ownConnectionScopedTo("mybucket/team/");
        var shared = new ScopedStorageGateway(
                connectionScoped, new Grant(List.of(scope("mybucket", "", SharePermission.FULL))));

        assertThat(shared.permissionAt("mybucket", "team/clip.mp4")).isEqualTo(SharePermission.FULL);
        assertThat(shared.permissionAt("mybucket", "elsewhere/clip.mp4")).isNull();
        assertForbidden(() -> shared.getObject("mybucket", "elsewhere/clip.mp4"));
    }

    /** {@link #noGatewayOperationEscapesTheGrant}, for the owner's own scope. */
    @ParameterizedTest(name = "{0}")
    @MethodSource("mediatedOperations")
    void noGatewayOperationEscapesAnOwnersConnectionScope(Method operation) {
        assertEveryOperationDenied(ownConnectionScopedTo("mybucket/team/"), operation);
    }

    // --- the property that survives the interface growing ---------------------------------------

    /**
     * Implementing every method is what the compiler forces; <em>checking the grant inside it</em>
     * is what this forces. The interface grows on the main line — multipart upload landed after
     * this decorator was written — and a method that merely delegates would be a silent
     * cross-tenant hole that no other test here would notice.
     */
    @ParameterizedTest(name = "{0}")
    @MethodSource("mediatedOperations")
    void noGatewayOperationEscapesTheGrant(Method operation) {
        assertEveryOperationDenied(new ScopedStorageGateway(delegate, Grant.NONE), operation);
    }

    /**
     * A recipient drives the owner's credentials, so whatever the provider says about them names the
     * owner's account. Every operation that reaches storage must hand a recipient the masked text,
     * presign and multipart included; the reflection keeps that true as the interface grows.
     */
    @ParameterizedTest(name = "{0}")
    @MethodSource("operationsReachingTheOwnersStorage")
    void everyOperationHandsARecipientTheRefusalWithTheOwnersAccountMasked(Method operation) {
        StorageGateway refusing = refusingStorage();

        assertThatThrownBy(() -> operation.invoke(
                        new ScopedStorageGateway(
                                refusing, Grant.UNRESTRICTED, ScopedStorageGateway.Caller.SHARE_RECIPIENT),
                        argumentsFor(operation)))
                .isInstanceOf(InvocationTargetException.class)
                .cause()
                .isInstanceOfSatisfying(StorageException.class, refusal -> {
                    assertThat(refusal.providerError().message()).isEqualTo(MASKED_REFUSAL);
                    assertThat(refusal.getMessage()).doesNotContain("123456789012");
                    assertThat(refusal.getErrorCode()).isEqualTo("AccessDenied");
                });
    }

    /** A public link's visitor is narrowed like the owner but is not the owner, and reads it masked. */
    @ParameterizedTest(name = "{0}")
    @MethodSource("operationsReachingStorage")
    void everyOperationHandsAVisitorTheRefusalWithTheOwnersAccountMasked(Method operation) {
        var visitor = new ScopedStorageGateway(
                refusingStorage(), Grant.UNRESTRICTED, ScopedStorageGateway.Caller.PUBLIC_LINK_VISITOR);

        assertThatThrownBy(() -> operation.invoke(visitor, argumentsFor(operation)))
                .isInstanceOf(InvocationTargetException.class)
                .cause()
                .isInstanceOfSatisfying(
                        StorageException.class,
                        refusal -> assertThat(refusal.providerError().message()).isEqualTo(MASKED_REFUSAL));
    }

    /** Under owner rules, but no owner: a visitor gets none of the owner's bucket administration. */
    @Test
    void aVisitorIsRefusedBucketAdministrationOnTheLinksOwnBucket() {
        var visitor = new ScopedStorageGateway(
                delegate,
                new Grant(List.of(scope(BUCKET, "", SharePermission.READ))),
                ScopedStorageGateway.Caller.PUBLIC_LINK_VISITOR);

        assertForbidden(() -> visitor.headBucket(BUCKET));
        assertForbidden(() -> visitor.putCorsRules(BUCKET, List.of()));
        verifyNoInteractions(delegate);
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("operationsReachingTheOwnersStorage")
    void everyOperationHandsAnOwnerOfAScopedConnectionTheRefusalWhole(Method operation) {
        StorageGateway refusing = refusingStorage();
        var ownScoped = new ScopedStorageGateway(refusing, Grant.UNRESTRICTED, ScopedStorageGateway.Caller.OWNER);

        assertThatThrownBy(() -> operation.invoke(ownScoped, argumentsFor(operation)))
                .isInstanceOf(InvocationTargetException.class)
                .cause()
                .isInstanceOfSatisfying(
                        StorageException.class,
                        refusal -> assertThat(refusal.providerError().message()).isEqualTo(ARN_REFUSAL));
    }

    /** A storage whose every call is refused with a message naming the owner's account. */
    private static StorageGateway refusingStorage() {
        return mock(StorageGateway.class, call -> {
            throw refusal();
        });
    }

    /**
     * Bucket administration never reaches storage for a recipient (reading CORS is not
     * administration, and is relayed), and the presign ceiling and {@code permissionAt} are answered
     * here; {@code capabilities} describes the provider and is no operation. Every other operation is
     * relayed.
     */
    private static final Set<String> NOT_RELAYED_FOR_A_SHARE = Set.of(
            "createBucket",
            "headBucket",
            "putCorsRules",
            "setBucketVersioning",
            "expireNoncurrentVersions",
            "readNoncurrentVersionExpiry",
            "isMfaDeleteOn",
            "isObjectLockOn",
            "effectivePresignMinutes",
            "permissionAt",
            "historyAt",
            "highestHistoryIn",
            "capabilities");

    /** What a visitor reaches: everything relayed but a file's history, which a visitor is refused. */
    static Stream<Method> operationsReachingStorage() {
        return gatewayOperationsExcept(NOT_RELAYED_FOR_A_SHARE).filter(method -> !readsHistory(method));
    }

    static Stream<Method> operationsReachingTheOwnersStorage() {
        return gatewayOperationsExcept(NOT_RELAYED_FOR_A_SHARE);
    }

    /**
     * The gateway methods that reach a file's history: the version reads, undelete and purge and
     * their checks, and a copy from a named version.
     */
    private static final Set<String> VERSION_READS = Set.of(
            "listVersionsPage",
            "listKeyVersionsPage",
            "deleteObjectVersion",
            "removeDeleteMarker",
            "requireMayRemoveDeleteMarker",
            "requireMayPurge",
            "presignGetVersion",
            "getObjectVersion",
            "getObjectVersionMetadata");

    private static boolean readsHistory(Method method) {
        return VERSION_READS.contains(method.getName())
                || (method.getName().equals("copyObject") && method.getParameterCount() == 8)
                || (method.getName().equals("uploadPartCopy") && method.getParameterCount() == 10);
    }

    static Stream<Method> historyOperations() {
        return gatewayOperationsExcept(Set.of()).filter(ScopedStorageGatewayTest::readsHistory);
    }

    // --- a file's history: where the scope holds it ------------------------------------------------

    /** A share with No history holds the history of nothing, whatever its level: even a whole-connection FULL share. */
    @ParameterizedTest(name = "{0}")
    @MethodSource("historyOperations")
    void aShareWithNoHistoryIsRefusedEveryVersionOperation(Method operation) {
        assertEveryOperationDenied(
                new ScopedStorageGateway(
                        delegate,
                        new Grant(List.of(scope("", "", SharePermission.FULL))),
                        ScopedStorageGateway.Caller.SHARE_RECIPIENT),
                operation);
    }

    /** A public link shows the file as it is now: an old version the owner replaced must not leak through it. */
    @ParameterizedTest(name = "{0}")
    @MethodSource("historyOperations")
    void aPublicLinkVisitorIsRefusedEveryVersionOperation(Method operation) {
        assertEveryOperationDenied(
                new ScopedStorageGateway(delegate, Grant.UNRESTRICTED, ScopedStorageGateway.Caller.PUBLIC_LINK_VISITOR),
                operation);
    }

    /** An owner's key with all four permissions still holds no history: no permission grants it. */
    @ParameterizedTest(name = "{0}")
    @MethodSource("historyOperations")
    void anOwnersKeyIsRefusedEveryVersionOperation(Method operation) {
        ScopedStorageGateway key = holding(
                FileOperation.LIST,
                FileOperation.OPEN,
                FileOperation.WRITE,
                FileOperation.REPLACE,
                FileOperation.DELETE);

        assertThatThrownBy(() -> operation.invoke(key, argumentsFor(operation)))
                .isInstanceOf(InvocationTargetException.class)
                .cause()
                .isInstanceOfSatisfying(
                        FileOperationDeniedException.class,
                        denied -> assertThat(denied.operation()).isEqualTo(FileOperation.HISTORY));
        verifyNoInteractions(delegate);
    }

    /** The owner of a scoped connection reads history inside the scope, and nowhere else. */
    @Test
    void anOwnerOfAScopedConnectionReadsHistoryOnlyInsideTheScope() {
        var owner = ownConnectionScopedTo("mybucket/team/");

        owner.getObjectVersion("mybucket", "team/notes.txt", "v1");

        verify(delegate).getObjectVersion("mybucket", "team/notes.txt", "v1");
        assertForbidden(() -> owner.getObjectVersion("mybucket", "elsewhere/notes.txt", "v1"));
        assertForbidden(() -> owner.listKeyVersionsPage("mybucket", "elsewhere/notes.txt", 10, null, null));
    }

    /** An owner's key with the four older permissions is decorated, and still does everything it did: every call but a history read reaches the storage, bucket administration included. */
    @ParameterizedTest(name = "{0}")
    @MethodSource("everythingButHistory")
    void anOwnersFourPermissionKeyDoesEverythingButReadHistory(Method operation) {
        ScopedStorageGateway key = holding(
                FileOperation.LIST,
                FileOperation.OPEN,
                FileOperation.WRITE,
                FileOperation.REPLACE,
                FileOperation.DELETE);

        try {
            operation.invoke(key, argumentsFor(operation));
        } catch (InvocationTargetException e) {
            // The stub storage answers nulls, which some operations go on to read; only a refusal fails here.
            assertThat(e.getCause()).isNotInstanceOf(ResponseStatusException.class);
        } catch (IllegalAccessException e) {
            throw new AssertionError(e);
        }
        // Passed through, not answered by the gateway itself: the storage saw the call. Only the
        // questions about history answer here, with no history.
        if (!Set.of("historyAt", "highestHistoryIn").contains(operation.getName())) {
            assertThat(mockingDetails(delegate).getInvocations()).isNotEmpty();
        }
    }

    /** No scope does not mean every permission: a List-only key still cannot change or create a bucket. */
    @Test
    void anOwnersListOnlyKeyWithNoScopeIsRefusedBucketAdministration() {
        ScopedStorageGateway key = holding(FileOperation.LIST);

        assertForbidden(() -> key.putCorsRules(BUCKET, List.of()));
        assertForbidden(() -> key.createBucket("new-bucket", null));
        verify(delegate, never()).putCorsRules(anyString(), any());
        verify(delegate, never()).createBucket(anyString(), any());
    }

    /** Scoped to the whole bucket, a List-only key still cannot change it. */
    @Test
    void anOwnersListOnlyKeyScopedToABucketIsRefusedBucketAdministration() {
        ScopedStorageGateway key = new ScopedStorageGateway(
                delegate,
                new Grant(List.of(scope(BUCKET, "", SharePermission.FULL))),
                Set.of(FileOperation.LIST),
                ScopedStorageGateway.Caller.OWNER);

        assertForbidden(() -> key.putCorsRules(BUCKET, List.of()));
        verify(delegate, never()).putCorsRules(anyString(), any());
    }

    static Stream<Method> everythingButHistory() {
        return gatewayOperationsExcept(Set.of()).filter(method -> !readsHistory(method));
    }

    /** A copy of the current object needs no history, so a key that may open and write still copies. */
    @Test
    void aCopyOfTheCurrentObjectNeedsNoHistory() {
        ScopedStorageGateway key = holding(
                FileOperation.LIST,
                FileOperation.OPEN,
                FileOperation.WRITE,
                FileOperation.REPLACE,
                FileOperation.DELETE);

        key.copyObject("b", "a.txt", null, "b", "copy.txt", null, null, null);

        verify(delegate).copyObject("b", "a.txt", null, "b", "copy.txt", null, null, null);
    }

    /** The owner of a scoped connection purges and undeletes inside the scope, and nowhere else. */
    @Test
    void anOwnerOfAScopedConnectionPurgesAndUndeletesOnlyInsideTheScope() {
        var owner = ownConnectionScopedTo("mybucket/team/");

        owner.deleteObjectVersion("mybucket", "team/notes.txt", "v1", FileOperation.all());
        owner.removeDeleteMarker("mybucket", "team/notes.txt", "null");

        verify(delegate).deleteObjectVersion(eq("mybucket"), eq("team/notes.txt"), eq("v1"), any());
        verify(delegate).removeDeleteMarker("mybucket", "team/notes.txt", "null");
        assertForbidden(() -> owner.deleteObjectVersion("mybucket", "elsewhere/a.txt", "v1", FileOperation.all()));
        assertForbidden(() -> owner.removeDeleteMarker("mybucket", "elsewhere/a.txt", "m1"));
    }

    /** The newest-entry guard below is handed only what the caller holds at the key. */
    @Test
    @SuppressWarnings("unchecked")
    void aPurgeHandsTheDelegateWhatTheCallerHoldsAtTheKey() {
        var caller = new ScopedStorageGateway(
                delegate,
                Grant.UNRESTRICTED,
                Set.of(FileOperation.LIST, FileOperation.HISTORY, FileOperation.PURGE),
                ScopedStorageGateway.Caller.OWNER);

        caller.deleteObjectVersion(BUCKET, "a.txt", "v1", FileOperation.all());

        ArgumentCaptor<Set<FileOperation>> held = ArgumentCaptor.forClass(Set.class);
        verify(delegate).deleteObjectVersion(eq(BUCKET), eq("a.txt"), eq("v1"), held.capture());
        assertThat(held.getValue())
                .containsExactlyInAnyOrder(FileOperation.LIST, FileOperation.HISTORY, FileOperation.PURGE);
    }

    /** Undoing a deletion writes the file back; a "null" marker's removal can also purge a file written since. */
    @Test
    void undoingADeletionNeedsWriteAndReplaceAndANullMarkerAlsoDelete() {
        var caller = new ScopedStorageGateway(
                delegate,
                Grant.UNRESTRICTED,
                Set.of(FileOperation.HISTORY, FileOperation.WRITE, FileOperation.REPLACE),
                ScopedStorageGateway.Caller.OWNER);

        caller.removeDeleteMarker(BUCKET, "a.txt", "m1");

        verify(delegate).removeDeleteMarker(BUCKET, "a.txt", "m1");
        assertThatThrownBy(() -> caller.removeDeleteMarker(BUCKET, "a.txt", "null"))
                .isInstanceOfSatisfying(
                        FileOperationDeniedException.class,
                        denied -> assertThat(denied.operation()).isEqualTo(FileOperation.DELETE));
    }

    /** Purge is its own grant: an owner holding history but not purge is refused before any storage call. */
    @Test
    void historyWithoutPurgeCannotPurge() {
        var caller = new ScopedStorageGateway(
                delegate,
                Grant.UNRESTRICTED,
                java.util.EnumSet.complementOf(java.util.EnumSet.of(FileOperation.PURGE)),
                ScopedStorageGateway.Caller.OWNER);

        assertThatThrownBy(() -> caller.deleteObjectVersion(BUCKET, "a.txt", "v1", FileOperation.all()))
                .isInstanceOfSatisfying(
                        FileOperationDeniedException.class,
                        denied -> assertThat(denied.operation()).isEqualTo(FileOperation.PURGE));
        verifyNoInteractions(delegate);
    }

    /** The provider's markers pass through the grant's filter untouched. */
    @Test
    void aVersionPageKeepsTheProvidersMarkers() {
        var owner = ownConnectionScopedTo("mybucket/team/");
        when(delegate.listVersionsPage("mybucket", "team/", null, 10, null, null))
                .thenReturn(new ObjectVersionPage(
                        List.of(new ObjectVersion("team/a.txt", "v1", true, false, 1L, null, "\"e\"", null)),
                        List.of(),
                        "team/b.txt",
                        "v9"));

        ObjectVersionPage page = owner.listVersionsPage("mybucket", "team/", null, 10, null, null);

        assertThat(page.versions()).extracting(ObjectVersion::key).containsExactly("team/a.txt");
        assertThat(page.nextKeyMarker()).isEqualTo("team/b.txt");
        assertThat(page.nextVersionIdMarker()).isEqualTo("v9");
    }

    private void assertEveryOperationDenied(ScopedStorageGateway gateway, Method operation) {
        assertThatThrownBy(() -> operation.invoke(gateway, argumentsFor(operation)))
                .isInstanceOf(InvocationTargetException.class)
                .cause()
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        verifyNoInteractions(delegate);
    }

    /**
     * {@code permissionAt} and {@code historyAt} are the question itself, not an operation; {@code listBuckets} answers an
     * empty list rather than denying, because "you were granted no buckets" is a complete answer;
     * {@code effectivePresignMinutes} reports this gateway's own ceiling and touches no storage, and
     * {@code capabilities} reports what the provider honours, which no grant changes.
     * Everything else must deny — adding a name here is how a real operation would slip the grant.
     */
    private static final Set<String> NOT_DENIALS = Set.of(
            "permissionAt", "historyAt", "highestHistoryIn", "listBuckets", "effectivePresignMinutes", "capabilities");

    static Stream<Method> mediatedOperations() {
        return gatewayOperationsExcept(NOT_DENIALS);
    }

    private static Stream<Method> gatewayOperationsExcept(Set<String> excluded) {
        return Stream.of(StorageGateway.class.getDeclaredMethods())
                .filter(method -> !excluded.contains(method.getName()))
                .sorted(Comparator.comparing(Method::getName));
    }

    /** Values that get past argument validation and reach the grant check — the point is which
     *  method is called, never what it is called with. A non-empty key list matters: a bulk delete
     *  of nothing has nothing to refuse. */
    private static Object[] argumentsFor(Method operation) {
        return Stream.of(operation.getParameterTypes())
                .map(type -> {
                    if (type == String.class) {
                        return "some/key";
                    }
                    if (type == int.class) {
                        return 1;
                    }
                    if (type == long.class) {
                        return 0L;
                    }
                    if (type == List.class) {
                        return List.of("some/key");
                    }
                    if (type == Map.class) {
                        return Map.of();
                    }
                    if (type == ObjectAttributes.class) {
                        return new ObjectAttributes("application/octet-stream", null, null, null, null, Map.of());
                    }
                    if (type == InputStream.class) {
                        return new ByteArrayInputStream(new byte[0]);
                    }
                    if (type == byte[].class) {
                        return new byte[0];
                    }
                    if (type == boolean.class) {
                        return false;
                    }
                    if (type == Integer.class) {
                        return 30;
                    }
                    if (type == Set.class) {
                        return FileOperation.all();
                    }
                    throw new IllegalStateException("No stand-in argument for " + type
                            + "; teach argumentsFor about it rather than skipping the method");
                })
                .toArray();
    }

    /** A scope narrows what may be reached, never what the provider honours. */
    @Test
    void capabilitiesAreTheProvidersWhateverTheScope() {
        ProviderCapabilities aws = ProviderCapabilities.of(ProviderCapabilities.Provider.AWS);
        when(delegate.capabilities()).thenReturn(aws);

        assertThat(ownConnectionScopedTo("bucket/").capabilities()).isSameAs(aws);
        assertThat(gatewayFor(scope("bucket", "", SharePermission.READ)).capabilities())
                .isSameAs(aws);
    }

    // ----- the caller's own operations: an MCP token's file permissions -----

    /** A whole-connection FULL grant, so only the caller's own operations decide. */
    private ScopedStorageGateway holding(FileOperation... operations) {
        return new ScopedStorageGateway(
                delegate,
                Grant.UNRESTRICTED,
                operations.length == 0 ? Set.of() : Set.of(operations),
                ScopedStorageGateway.Caller.OWNER);
    }

    private static final FileOperation[] WRITE_ONLY = {FileOperation.WRITE};

    /** What a caller's operations do not gate: bucket-level calls and the questions about the gateway. */
    private static final Set<String> NOT_FILE_OPERATIONS = Set.of(
            "permissionAt",
            "historyAt",
            "highestHistoryIn",
            "listBuckets",
            "effectivePresignMinutes",
            "capabilities",
            "getCorsRules",
            "putCorsRules",
            "headBucket",
            "createBucket",
            "getBucketVersioning",
            "setBucketVersioning",
            "expireNoncurrentVersions",
            "readNoncurrentVersionExpiry",
            "isMfaDeleteOn",
            "isObjectLockOn");

    static Stream<Method> fileOperations() {
        return gatewayOperationsExcept(NOT_FILE_OPERATIONS);
    }

    /** Fails closed by construction: a caller holding nothing reaches no file, through any method. */
    @ParameterizedTest
    @MethodSource("fileOperations")
    void aCallerHoldingNoOperationReachesNoFile(Method operation) {
        ScopedStorageGateway gateway = holding();

        assertThatThrownBy(() -> operation.invoke(gateway, argumentsFor(operation)))
                .isInstanceOf(InvocationTargetException.class)
                .cause()
                .isInstanceOf(FileOperationDeniedException.class);
        verifyNoInteractions(delegate);
    }

    @Test
    void writeOnly_cannotListAnywhere() {
        ScopedStorageGateway gateway = holding(WRITE_ONLY);

        assertThatThrownBy(() -> gateway.listPage(BUCKET, "", "/", 10, null))
                .isInstanceOf(FileOperationDeniedException.class)
                .extracting(e -> ((FileOperationDeniedException) e).operation())
                .isEqualTo(FileOperation.LIST);
        assertForbidden(() -> gateway.listPageAfter(BUCKET, "", 10, null));
        assertForbidden(() -> gateway.listKeys(BUCKET, ""));
        verifyNoInteractions(delegate);
    }

    @Test
    void writeOnly_cannotOpenAFile() {
        ScopedStorageGateway gateway = holding(WRITE_ONLY);

        assertForbidden(() -> gateway.getObject(BUCKET, "k"));
        assertForbidden(() -> gateway.getObjectRange(BUCKET, "k", 0, 1));
        assertForbidden(() -> gateway.getObjectMetadata(BUCKET, "k"));
        assertForbidden(() -> gateway.presignGet(BUCKET, "k", 5, null, null));
        verifyNoInteractions(delegate);
    }

    @Test
    void writeOnly_cannotDeleteOrEditMetadata() {
        ScopedStorageGateway gateway = holding(WRITE_ONLY);

        assertForbidden(() -> gateway.deleteObject(BUCKET, "k"));
        assertForbidden(() -> gateway.bulkDelete(BUCKET, List.of("k")));
        assertForbidden(() -> gateway.replaceObjectMetadata(BUCKET, "k", Map.of(), Map.of(), null));
        verifyNoInteractions(delegate);
    }

    /** The "name is free" check answers only yes or no, so a caller who may write may ask it. */
    @Test
    void writeOnly_mayAskWhetherANameIsTaken() {
        when(delegate.doesObjectExist(BUCKET, "k")).thenReturn(true);

        assertThat(holding(WRITE_ONLY).doesObjectExist(BUCKET, "k")).isTrue();
    }

    @Test
    void writeOnly_createsAFileWhoseNameIsFree() {
        when(delegate.doesObjectExist(BUCKET, "new.txt")).thenReturn(false);
        InputStream body = new ByteArrayInputStream(new byte[1]);

        holding(WRITE_ONLY).putObject(BUCKET, "new.txt", body, ObjectAttributes.NONE, 1, null);

        verify(delegate).putObject(BUCKET, "new.txt", body, ObjectAttributes.NONE, 1, null);
    }

    @Test
    void writeOnly_cannotOverwriteATakenName() {
        when(delegate.doesObjectExist(BUCKET, "taken.txt")).thenReturn(true);

        assertThatThrownBy(() -> holding(WRITE_ONLY)
                        .putObject(
                                BUCKET,
                                "taken.txt",
                                new ByteArrayInputStream(new byte[1]),
                                ObjectAttributes.NONE,
                                1,
                                null))
                .isInstanceOf(NameTakenException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.CONFLICT);
        verify(delegate, never()).putObject(any(), any(), any(), any(), anyLong(), any());
    }

    /** A write naming the revision it replaces is a replace whatever the key holds. */
    @Test
    void writeOnly_cannotWriteWithIfMatch() {
        assertForbidden(() -> holding(WRITE_ONLY)
                .putObject(BUCKET, "k", new ByteArrayInputStream(new byte[1]), ObjectAttributes.NONE, 1, "\"v1\""));
        verifyNoInteractions(delegate);
    }

    private static final List<MultipartPart> PARTS =
            List.of(new MultipartPart(1, "\"0123456789abcdef0123456789abcdef\""));

    @Test
    void writeOnly_cannotCompleteAnUploadOntoATakenName() {
        when(delegate.doesObjectExist(BUCKET, "big.bin")).thenReturn(true);
        when(delegate.getObjectMetadata(BUCKET, "big.bin"))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"someone-elses\""), Map.of(), null));

        assertThatThrownBy(() -> holding(WRITE_ONLY).completeMultipartUpload(BUCKET, "big.bin", "u", PARTS))
                .isInstanceOf(NameTakenException.class);
        verify(delegate, never()).completeMultipartUpload(any(), any(), any(), any());
    }

    /** A retried completion whose first try landed: its own result is there and the upload is gone. */
    @Test
    void writeOnly_aRepeatedCompletionThatAlreadyLandedIsDone() {
        when(delegate.doesObjectExist(BUCKET, "big.bin")).thenReturn(true);
        when(delegate.getObjectMetadata(BUCKET, "big.bin"))
                .thenReturn(
                        new ObjectMeta(Map.of("ETag", MultipartETag.of(PARTS).orElseThrow()), Map.of(), null));
        when(delegate.listParts(BUCKET, "big.bin", "u"))
                .thenThrow(StorageException.service("NoSuchUpload", 404, "gone", null));

        holding(WRITE_ONLY).completeMultipartUpload(BUCKET, "big.bin", "u", PARTS);

        verify(delegate, never()).completeMultipartUpload(any(), any(), any(), any());
    }

    /** Another open upload of the same parts would replace the file, metadata and all. */
    @Test
    void writeOnly_cannotCompleteASecondUploadOfTheSamePartsOntoItsOwnFile() {
        when(delegate.doesObjectExist(BUCKET, "big.bin")).thenReturn(true);
        when(delegate.getObjectMetadata(BUCKET, "big.bin"))
                .thenReturn(
                        new ObjectMeta(Map.of("ETag", MultipartETag.of(PARTS).orElseThrow()), Map.of(), null));
        when(delegate.listParts(BUCKET, "big.bin", "second")).thenReturn(List.of());

        assertThatThrownBy(() -> holding(WRITE_ONLY).completeMultipartUpload(BUCKET, "big.bin", "second", PARTS))
                .isInstanceOf(NameTakenException.class);
        verify(delegate, never()).completeMultipartUpload(any(), any(), any(), any());
    }

    /** Outside its places a write-only key is told so, not that it lacks Open. */
    @Test
    void aNameCheckOutsideThePlacesIsAScopeRefusal() {
        ScopedStorageGateway gateway = new ScopedStorageGateway(
                delegate,
                new Grant(List.of(scope(BUCKET, "in/", SharePermission.FULL))),
                Set.of(FileOperation.WRITE),
                ScopedStorageGateway.Caller.OWNER);

        assertThatThrownBy(() -> gateway.doesObjectExist(BUCKET, "other/x"))
                .isInstanceOf(ScopeDeniedException.class)
                .isNotInstanceOf(FileOperationDeniedException.class);
    }

    /** Copy is Open at the source and Write at the destination, and still create-only without Replace. */
    @Test
    void copyNeedsOpenAtTheSourceAndANameFreeAtTheDestination() {
        assertThatThrownBy(() -> holding(WRITE_ONLY).copyObject(BUCKET, "a", BUCKET, "b"))
                .isInstanceOf(FileOperationDeniedException.class)
                .extracting(e -> ((FileOperationDeniedException) e).operation())
                .isEqualTo(FileOperation.OPEN);

        when(delegate.doesObjectExist(BUCKET, "b")).thenReturn(true);
        assertThatThrownBy(
                        () -> holding(FileOperation.OPEN, FileOperation.WRITE).copyObject(BUCKET, "a", BUCKET, "b"))
                .isInstanceOf(NameTakenException.class);
        verify(delegate, never()).copyObject(any(), any(), any(), any());
    }

    /** With Replace, a write goes straight through: no HEAD is spent on a caller who may overwrite. */
    @Test
    void aCallerWhoMayReplaceIsNotAskedWhetherTheNameIsTaken() {
        InputStream body = new ByteArrayInputStream(new byte[1]);

        holding(FileOperation.WRITE, FileOperation.REPLACE)
                .putObject(BUCKET, "taken.txt", body, ObjectAttributes.NONE, 1, null);

        verify(delegate, never()).doesObjectExist(any(), any());
        verify(delegate).putObject(BUCKET, "taken.txt", body, ObjectAttributes.NONE, 1, null);
    }

    /** Where the provider honours If-None-Match, a write-only caller's upload link is create-only whatever it asked. */
    @Test
    void writeOnly_uploadLinksAreSignedCreateOnlyWhereTheProviderHonoursIt() {
        when(delegate.capabilities()).thenReturn(ProviderCapabilities.of(ProviderCapabilities.Provider.AWS));

        holding(WRITE_ONLY).presignPut(BUCKET, "k", 5, false, ObjectAttributes.NONE);

        verify(delegate).presignPut(BUCKET, "k", 5, true, ObjectAttributes.NONE);
    }

    /** Elsewhere the condition would be a promise nothing keeps, so it is not signed: the name check is all. */
    @Test
    void writeOnly_uploadLinksCarryNoConditionTheProviderIgnores() {
        when(delegate.capabilities()).thenReturn(ProviderCapabilities.of(ProviderCapabilities.Provider.S3_COMPATIBLE));

        holding(WRITE_ONLY).presignPut(BUCKET, "k", 5, false, ObjectAttributes.NONE);

        verify(delegate).presignPut(BUCKET, "k", 5, false, ObjectAttributes.NONE);
    }

    /** An unconditional link could replace whatever lands later, so only a caller who may replace gets one. */
    @Test
    void writeOnly_getsNoUnconditionalUploadLink() {
        assertForbidden(() -> holding(WRITE_ONLY).presignPut(BUCKET, "k", 5));
    }

    /** The token and the share compose: a token holding everything on a READ share may only list and open. */
    @Test
    void theCallersOperationsAndTheSharesLevelBothApply() {
        ScopedStorageGateway gateway = new ScopedStorageGateway(
                delegate,
                new Grant(List.of(scope(BUCKET, "", SharePermission.READ))),
                FileOperation.all(),
                ScopedStorageGateway.Caller.SHARE_RECIPIENT);

        gateway.getObjectMetadata(BUCKET, "k");
        assertForbidden(() -> gateway.presignPut(BUCKET, "k", 5, true, ObjectAttributes.NONE));

        // And a list-only token on a FULL share may not open.
        ScopedStorageGateway listOnly = new ScopedStorageGateway(
                delegate,
                new Grant(List.of(scope(BUCKET, "", SharePermission.FULL))),
                Set.of(FileOperation.LIST),
                ScopedStorageGateway.Caller.SHARE_RECIPIENT);
        assertThatThrownBy(() -> listOnly.getObject(BUCKET, "k")).isInstanceOf(FileOperationDeniedException.class);
    }

    /** Unfinished uploads are writes in progress: listed for a caller who may write, refused otherwise. */
    @Test
    void unfinishedUploadsAreListedOnlyForACallerWhoMayWrite() {
        assertForbidden(
                () -> holding(FileOperation.LIST, FileOperation.OPEN).listMultipartUploads(BUCKET, "", 10, null, null));
    }

    // --- write only ------------------------------------------------------------------------

    @Test
    void writeOnlyScope_opensEmptyAndListsNothingInside() {
        var gateway = gatewayFor(scope(BUCKET, "drop/", SharePermission.WRITE_ONLY));

        ObjectPage page = gateway.listPage(BUCKET, "drop/", "/", 1000, null);

        assertThat(page.objects()).isEmpty();
        assertThat(page.commonPrefixes()).isEmpty();
        assertForbidden(() -> gateway.listPage(BUCKET, "other/", "/", 1000, null));
        assertForbidden(() -> gateway.listPageAfter(BUCKET, "drop/", 1000, null));
        assertForbidden(() -> gateway.listKeys(BUCKET, "drop/"));
        verify(delegate, never()).listPage(anyString(), anyString(), any(), anyInt(), any());
        verify(delegate, never()).listKeys(anyString(), anyString());
    }

    @Test
    void writeOnlyScope_isReachedFromAboveWithoutShowingWhatIsInIt() {
        var gateway = gatewayFor(scope(BUCKET, "team/drop/", SharePermission.WRITE_ONLY));

        ObjectPage page = gateway.listPage(BUCKET, "team/", "/", 1000, null);

        assertThat(page.commonPrefixes()).containsExactly("team/drop/");
        verify(delegate, never()).listPage(anyString(), anyString(), any(), anyInt(), any());
    }

    @Test
    void writeOnlyScope_opensNothing() {
        var gateway = gatewayFor(scope(BUCKET, "drop/", SharePermission.WRITE_ONLY));

        assertForbidden(() -> gateway.getObject(BUCKET, "drop/a.txt"));
        assertForbidden(() -> gateway.presignGet(BUCKET, "drop/a.txt", 5, null, null));
        assertForbidden(() -> gateway.getObjectMetadata(BUCKET, "drop/a.txt"));
    }

    @Test
    void writeOnlyScope_addsAFileButReplacesAndDeletesNone() {
        var gateway = gatewayFor(scope(BUCKET, "drop/", SharePermission.WRITE_ONLY));
        when(delegate.capabilities()).thenReturn(new ProviderCapabilities(true, true));

        gateway.presignPut(BUCKET, "drop/new.txt", 5, false, ObjectAttributes.NONE);

        verify(delegate)
                .presignPut(eq(BUCKET), eq("drop/new.txt"), eq(5), any(Boolean.class), eq(ObjectAttributes.NONE));
        assertForbidden(() -> gateway.presignPut(BUCKET, "drop/new.txt", 5));
        assertForbidden(() -> gateway.deleteObject(BUCKET, "drop/new.txt"));
    }

    @Test
    void readBesideWriteOnly_isReadAndWrite() {
        var gateway = gatewayFor(
                scope(BUCKET, "team/", SharePermission.READ), scope(BUCKET, "team/", SharePermission.WRITE_ONLY));
        when(delegate.permissionAt(anyString(), anyString())).thenReturn(SharePermission.FULL);

        gateway.listPage(BUCKET, "team/", "/", 1000, null);
        gateway.createMultipartUpload(BUCKET, "team/big.bin", ObjectAttributes.NONE);

        verify(delegate).listPage(BUCKET, "team/", "/", 1000, null);
        verify(delegate).createMultipartUpload(BUCKET, "team/big.bin", ObjectAttributes.NONE);
        assertThat(gateway.permissionAt(BUCKET, "team/big.bin")).isEqualTo(SharePermission.WRITE);
        assertForbidden(() -> gateway.deleteObject(BUCKET, "team/big.bin"));
    }
    // --- a share's History setting ------------------------------------------------------------------

    private ScopedStorageGateway recipientWith(ShareScope... scopes) {
        return new ScopedStorageGateway(
                delegate, new Grant(List.of(scopes)), ScopedStorageGateway.Caller.SHARE_RECIPIENT);
    }

    @Test
    void aReadAndWriteShareWithHistoryRestoresAndUndeletes() {
        var editor = recipientWith(new ShareScope(BUCKET, "team/", SharePermission.WRITE, HistoryAccess.SEE));

        editor.copyObject(BUCKET, "team/a.txt", "v1", BUCKET, "team/a.txt", null, null, "\"e\"");
        editor.removeDeleteMarker(BUCKET, "team/a.txt", "m1");

        verify(delegate).copyObject(BUCKET, "team/a.txt", "v1", BUCKET, "team/a.txt", null, null, "\"e\"");
        verify(delegate).removeDeleteMarker(BUCKET, "team/a.txt", "m1");
        // Removing a "null" marker can purge a file written since, which only DELETE allows.
        assertForbidden(() -> editor.removeDeleteMarker(BUCKET, "team/a.txt", "null"));
    }

    /** Can view a/ and edit b/: an old version of a/x copied into b/ would be read there, so the source needs history. */
    @Test
    void aCopyFromAVersionNeedsHistoryAtItsSource() {
        var caller = recipientWith(
                new ShareScope(BUCKET, "a/", SharePermission.READ),
                new ShareScope(BUCKET, "b/", SharePermission.WRITE, HistoryAccess.SEE));

        assertForbidden(() -> caller.copyObject(BUCKET, "a/x", "v1", BUCKET, "b/x", null, null, null));
        assertForbidden(() -> caller.uploadPartCopy(BUCKET, "b/x", "u", 1, BUCKET, "a/x", "v1", 0, 9, null));
        verify(delegate, never()).copyObject(any(), any(), any(), any(), any(), any(), any(), any());
    }

    @Test
    void aFullShareWithThePurgeChoicePurgesAndHandsTheGuardTheEffectsOperations() {
        var full = recipientWith(new ShareScope(BUCKET, "", SharePermission.FULL, HistoryAccess.PURGE));

        full.deleteObjectVersion(BUCKET, "a.txt", "v1", FileOperation.all());

        verify(delegate).deleteObjectVersion(eq(BUCKET), eq("a.txt"), eq("v1"), eq(FileOperation.all()));
    }

    /** The checks an undelete of several files and a purge run first refuse as the change would, and change nothing. */
    @Test
    void theChecksBeforeAChangeRefuseWhereTheChangeWould() {
        var reader = recipientWith(new ShareScope(BUCKET, "", SharePermission.READ, HistoryAccess.SEE));

        assertForbidden(() -> reader.requireMayRemoveDeleteMarker(BUCKET, "a.txt", "m1"));
        assertForbidden(() -> reader.requireMayPurge(BUCKET, "a.txt"));
        verifyNoInteractions(delegate);
    }

    @Test
    void aFullShareWithoutThePurgeChoiceCannotPurge() {
        var full = recipientWith(new ShareScope(BUCKET, "", SharePermission.FULL, HistoryAccess.SEE));

        assertForbidden(() -> full.deleteObjectVersion(BUCKET, "a.txt", "v1", FileOperation.all()));
        verifyNoInteractions(delegate);
    }

    /** Entries and folders outside the history scope are dropped, so a deleted folder never shows where history is not shared. */
    @Test
    void aVersionListingShowsOnlyWhatTheHistoryScopeCovers() {
        var caller = recipientWith(
                new ShareScope(BUCKET, "team/", SharePermission.READ, HistoryAccess.SEE),
                new ShareScope(BUCKET, "team/private/", SharePermission.FULL));
        when(delegate.listVersionsPage(BUCKET, "team/", "/", 10, null, null))
                .thenReturn(new ObjectVersionPage(
                        List.of(new ObjectVersion("team/a.txt", "v1", true, false, 1L, null, "\"e\"", null)),
                        List.of("team/old/", "team/private/"),
                        "team/z",
                        "v9"));

        ObjectVersionPage page = caller.listVersionsPage(BUCKET, "team/", "/", 10, null, null);

        assertThat(page.versions()).extracting(ObjectVersion::key).containsExactly("team/a.txt");
        assertThat(page.commonPrefixes()).containsExactly("team/old/", "team/private/");
        assertThat(page.nextKeyMarker()).isEqualTo("team/z");
    }

    @Test
    void aVersionListingAboveTheHistoryScopeShowsOnlyTheWayDown() {
        var caller = recipientWith(
                new ShareScope(BUCKET, "team/seen/", SharePermission.READ, HistoryAccess.SEE),
                new ShareScope(BUCKET, "team/plain/", SharePermission.FULL));

        ObjectVersionPage page = caller.listVersionsPage(BUCKET, "team/", "/", 10, null, null);

        assertThat(page.commonPrefixes()).containsExactly("team/seen/");
        assertThat(page.versions()).isEmpty();
        assertForbidden(() -> caller.listVersionsPage(BUCKET, "team/plain/", "/", 10, null, null));
        verifyNoInteractions(delegate);
    }

    /** What a row reports is the lower of the share's history and the connection's own. */
    @Test
    void historyAtIsTheLowerOfTheGrantAndTheDelegate() {
        when(delegate.historyAt(anyString(), anyString())).thenReturn(HistoryAccess.SEE);
        var full = recipientWith(new ShareScope(BUCKET, "", SharePermission.FULL, HistoryAccess.PURGE));
        var plain = recipientWith(new ShareScope(BUCKET, "", SharePermission.FULL));

        assertThat(full.historyAt(BUCKET, "a.txt")).isEqualTo(HistoryAccess.SEE);
        assertThat(plain.historyAt(BUCKET, "a.txt")).isEqualTo(HistoryAccess.NONE);
    }
}
