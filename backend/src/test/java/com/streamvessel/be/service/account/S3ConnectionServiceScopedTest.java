package com.streamvessel.be.service.account;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.CorsOutcome;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.ConnectionTestResult;
import com.streamvessel.be.service.storage.ProviderError;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.web.server.ResponseStatusException;

/**
 * A connection restricted to one {@code bucket/prefix/}. The credentials behind one typically
 * cannot call {@code ListBuckets} at all — that is the reason to scope it — so every path that
 * used to reach for a bucket listing has to answer from the stored scope instead, and testing the
 * connection has to prove reachability some other way.
 */
class S3ConnectionServiceScopedTest {

    private static final String ENDPOINT = "https://s3.example.com";

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final S3Service s3Service = mock(S3Service.class);
    private final ConnectionSecrets connectionSecrets = mock(ConnectionSecrets.class);
    private final S3ClientProvider clientProvider = mock(S3ClientProvider.class);
    private final EncryptorService encryptorService = mock(EncryptorService.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final CorsService corsService = mock(CorsService.class);
    private final S3ConnectionService service = new S3ConnectionService(
            repository,
            s3Service,
            encryptorService,
            connectionSecrets,
            corsService,
            clientProvider,
            mock(ConnectionRegionHints.class),
            mock(ApplicationEventPublisher.class));

    {
        when(corsService.checkCors(any(), any()))
                .thenAnswer(call -> CorsOutcome.of(call.getArgument(1), CorsStatus.CONFIGURED));
    }

    private S3ConnectionDto dto(String bucketPath) {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setAccessKey("k");
        dto.setSecretKey("s");
        dto.setServiceEndpoint(ENDPOINT);
        dto.setConnectionName("n");
        dto.setBucketPath(bucketPath);
        return dto;
    }

    private ConnectionTestResult check(String bucketPath) {
        when(clientProvider.createGeneralGateway("k", "s", ENDPOINT, null, null))
                .thenReturn(gateway);
        return service.checkS3Connection(1L, dto(bucketPath));
    }

    private static StorageException serviceError(String errorCode, int status) {
        return StorageException.service(errorCode, status, errorCode == null ? "no code" : errorCode, null);
    }

    private void listingFails(StorageException ex) {
        when(gateway.listPage(eq("mybucket"), eq("team/"), any(), anyInt(), any()))
                .thenThrow(ex);
    }

    private void listingDenied() {
        listingFails(serviceError("AccessDenied", 403));
    }

    // --- the probe --------------------------------------------------------------------------

    @Test
    void aReachableScopeComesBackAsItsBucketAndPrefix() {
        ConnectionTestResult result = check("mybucket/team/");

        assertThat(result.isSuccess()).isTrue();
        assertThat(result.getMode()).isEqualTo(ConnectionTestResult.MODE_SCOPED);
        assertThat(result.getBucket()).isEqualTo("mybucket");
        assertThat(result.getPrefix()).isEqualTo("team/");
        verify(gateway).listPage("mybucket", "team/", null, 1, null);
    }

    /** The form says whether a browser may reach the bucket, so the one bucket's CORS is checked too. */
    @Test
    void aReachableScopeReportsItsBucketsCors() {
        ConnectionTestResult result = check("mybucket/team/");

        assertThat(result.getCorsStatus()).isEqualTo(CorsStatus.CONFIGURED);
        verify(corsService).checkCors(gateway, "mybucket");
    }

    /**
     * A key limited to a prefix often may not read bucket settings. That is reported, not fatal:
     * the scope itself was reachable, so the test still passes.
     */
    @Test
    void aCorsCheckTheKeyMayNotMakeStillPassesTheTest() {
        when(clientProvider.createGeneralGateway("k", "s", ENDPOINT, null, null))
                .thenReturn(gateway);
        when(corsService.checkCors(gateway, "mybucket")).thenReturn(CorsOutcome.failed("mybucket", "AccessDenied"));

        ConnectionTestResult result = service.checkS3Connection(1L, dto("mybucket/team/"));

        assertThat(result.isSuccess()).isTrue();
        assertThat(result.getCorsStatus()).isEqualTo(CorsStatus.FAILED);
        assertThat(result.getCorsError()).isEqualTo("AccessDenied");
    }

    /**
     * The policy this whole feature exists to accommodate: {@code s3:ListBucket} granted only
     * under an {@code s3:prefix} condition. {@code HeadBucket} carries no prefix and is therefore
     * denied, so probing it first would reject a connection whose listing works perfectly.
     */
    @Test
    void aPrefixConditionedPolicyThatDeniesHeadBucketStillPasses() {
        doThrow(serviceError(null, 403)).when(gateway).headBucket("mybucket");

        assertThat(check("mybucket/team/").isSuccess()).isTrue();
    }

    /** The stored scope carries a trailing slash, so that is the prefix the probe must ask about. */
    @Test
    void anUnslashedPrefixIsProbedAndEchoedInItsStoredForm() {
        ConnectionTestResult result = check("mybucket/team");

        assertThat(result.getPrefix()).isEqualTo("team/");
        verify(gateway).listPage("mybucket", "team/", null, 1, null);
    }

    /**
     * Testing a saved connection without restating its scope must probe the stored one — the save
     * would have kept it, and treating the omission as unscoped falls back to {@code ListBuckets},
     * the call these credentials are least likely to be allowed to make.
     */
    @Test
    void testingASavedConnectionWithoutRestatingItsScopeProbesTheStoredOne() {
        S3ConnectionEntity stored = new S3ConnectionEntity();
        stored.setBucketPath("mybucket/team/");
        when(repository.findByIdAndUserId(any(), any())).thenReturn(java.util.Optional.of(stored));
        when(clientProvider.createGeneralGateway(any(), any(), any(), any(), any()))
                .thenReturn(gateway);

        S3ConnectionDto dto = dto(null);
        dto.setConnectionId(java.util.UUID.randomUUID());
        dto.setNewSecretKey(true);
        ConnectionTestResult result = service.checkS3Connection(1L, dto);

        assertThat(result.getMode()).isEqualTo(ConnectionTestResult.MODE_SCOPED);
        verify(gateway).listPage("mybucket", "team/", null, 1, null);
        verify(gateway, never()).listBuckets();
    }

    /** The one call a restricted key is least likely to be allowed to make. */
    @Test
    void aScopedTestNeverListsBuckets() {
        check("mybucket/team/");

        verify(gateway, never()).listBuckets();
    }

    @Test
    void anUnscopedTestStillListsBuckets() {
        ConnectionTestResult result = check("");

        assertThat(result.getMode()).isEqualTo(ConnectionTestResult.MODE_UNSCOPED);
        verify(gateway).listBuckets();
        verify(gateway, never()).headBucket(any());
    }

    @Test
    void keysThatMayNotListBucketsAreAskedForABucketPath() {
        when(gateway.listBuckets()).thenThrow(serviceError("AccessDenied", 403));

        ConnectionTestResult result = check("");

        assertThat(result.isSuccess()).isFalse();
        assertThat(result.getError()).isEqualTo("ListBucketsDenied");
        assertThat(result.getErrorField()).isEqualTo("bucketPath");
    }

    @Test
    void rejectedKeysOnAnUnscopedTestStayTheProvidersCode() {
        when(gateway.listBuckets()).thenThrow(serviceError("InvalidAccessKeyId", 403));

        assertThat(check("").getError()).isEqualTo("InvalidAccessKeyId");
    }

    @Test
    void aMissingBucketIsNoSuchBucketOnTheBucketPathField() {
        listingFails(serviceError("NoSuchBucket", 404));

        ConnectionTestResult result = check("mybucket/team/");

        assertThat(result.isSuccess()).isFalse();
        assertThat(result.getError()).isEqualTo("NoSuchBucket");
        assertThat(result.getErrorField()).isEqualTo("bucketPath");
    }

    /** HeadBucket replies with headers only, so a missing bucket often carries no error code. */
    @Test
    void aDeniedListingOnABucketThatIsNotThereIsNoSuchBucket() {
        listingDenied();
        doThrow(serviceError(null, 404)).when(gateway).headBucket("mybucket");

        assertThat(check("mybucket/team/").getError()).isEqualTo("NoSuchBucket");
    }

    @Test
    void aDeniedListingOnABucketThatAlsoRefusesHeadIsBucketForbidden() {
        listingDenied();
        doThrow(serviceError("AccessDenied", 403)).when(gateway).headBucket("mybucket");

        ConnectionTestResult result = check("mybucket/team/");

        assertThat(result.getError()).isEqualTo("BucketForbidden");
        assertThat(result.getErrorField()).isEqualTo("bucketPath");
    }

    /**
     * The distinction the second call exists for: the bucket answers, so the denial is about the
     * prefix, and pointing the user at the bucket name would send them to fix the wrong thing.
     */
    @Test
    void aDeniedListingOnAReachableBucketIsPrefixForbidden() {
        listingDenied();

        ConnectionTestResult result = check("mybucket/team/");

        assertThat(result.getError()).isEqualTo("PrefixForbidden");
        assertThat(result.getErrorField()).isEqualTo("bucketPath");
    }

    /**
     * A 403 too, and nothing to do with the scope. The listing answers with a body, so its code is
     * there to be read — the second reason the listing leads rather than {@code HeadBucket}.
     */
    @Test
    void badCredentialsKeepTheirOwnCodeAndField() {
        listingFails(serviceError("InvalidAccessKeyId", 403));

        ConnectionTestResult result = check("mybucket/team/");

        assertThat(result.getError()).isEqualTo("InvalidAccessKeyId");
        assertThat(result.getErrorField()).isNull();
        verify(gateway, never()).headBucket(any());
    }

    @Test
    void aCodelessServerErrorIsNamedAndCarriesTheProvidersAnswer() {
        listingFails(StorageException.service(null, 500, "Internal Error", "Internal Error", null, null));

        ConnectionTestResult result = check("mybucket/team/");

        assertThat(result.getError()).isEqualTo("StorageRejected");
        assertThat(result.getErrorField()).isNull();
        assertThat(result.getProvider()).isEqualTo(new ProviderError(500, "Internal Error"));
    }

    @Test
    void anUnreachableHostIsReportedAgainstTheEndpointNotTheScope() {
        listingFails(StorageException.client(true, "no such host", null));

        ConnectionTestResult result = check("mybucket/team/");

        assertThat(result.getError()).isEqualTo("UnknownHost");
        assertThat(result.getErrorField()).isNull();
    }

    @Test
    void aFailureThatNeverReachedTheStorageIsNamedWithoutBlockingTheRetry() {
        listingFails(StorageException.client(false, null, null));

        ConnectionTestResult result = check("mybucket/team/");

        assertThat(result.getError()).isEqualTo("StorageUnreachable");
        assertThat(result.getErrorField()).isNull();
        assertThat(result.getProvider()).isNull();
    }

    // --- what the scope replaces --------------------------------------------------------------

    @Test
    void aScopedConnectionAnswersItsBucketWithoutCallingS3() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setBucketPath("mybucket/team/");

        assertThat(service.getConnectionBuckets(connection)).containsExactly("mybucket");
        verify(s3Service, never()).getBucketList(any());
    }

    // --- persistence --------------------------------------------------------------------------

    private void stubSave() {
        when(repository.save(any())).thenAnswer(inv -> inv.getArgument(0));
    }

    @Test
    void theScopeIsStoredInItsCanonicalForm() {
        stubSave();

        service.createConnection(1L, dto("s3://mybucket/team"), null);

        assertThat(savedConnection().getBucketPath()).isEqualTo("mybucket/team/");
    }

    /** An unscoped connection must be indistinguishable from one that predates the column. */
    @Test
    void anEmptyScopeIsStoredAsNull() {
        stubSave();

        service.createConnection(1L, dto("  "), null);

        assertThat(savedConnection().getBucketPath()).isNull();
    }

    /**
     * The field is a restriction, so an update that does not mention it must not lift it — an old
     * client renaming a connection would otherwise widen what it can reach, with no signal.
     */
    @Test
    void anUpdateOmittingTheScopeKeepsIt() {
        stubSave();
        S3ConnectionEntity stored = new S3ConnectionEntity();
        stored.setBucketPath("mybucket/team/");
        when(repository.findByIdAndUserId(any(), any())).thenReturn(java.util.Optional.of(stored));

        service.updateConnection(1L, java.util.UUID.randomUUID(), dto(null), null);

        assertThat(savedConnection().getBucketPath()).isEqualTo("mybucket/team/");
    }

    @Test
    void anUpdateSendingAnEmptyScopeRemovesIt() {
        stubSave();
        S3ConnectionEntity stored = new S3ConnectionEntity();
        stored.setBucketPath("mybucket/team/");
        when(repository.findByIdAndUserId(any(), any())).thenReturn(java.util.Optional.of(stored));

        service.updateConnection(1L, java.util.UUID.randomUUID(), dto(""), null);

        assertThat(savedConnection().getBucketPath()).isNull();
    }

    /** Normalising adds the trailing slash, so a value that fitted as typed can still overflow. */
    @Test
    void aScopeThatOnlyOverflowsOnceNormalisedIsRefused() {
        String atTheLimit = "mybucket/" + "x".repeat(com.streamvessel.be.util.BucketPath.MAX_LENGTH - 9);

        assertThatThrownBy(() -> service.createConnection(1L, dto(atTheLimit), null))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("too long");
    }

    private S3ConnectionEntity savedConnection() {
        ArgumentCaptor<S3ConnectionEntity> saved = ArgumentCaptor.forClass(S3ConnectionEntity.class);
        verify(repository).save(saved.capture());
        return saved.getValue();
    }
}
