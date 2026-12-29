package com.streamvessel.be.controller.advice;

import static com.streamvessel.be.service.storage.OwnerAccountRefusals.ARN_REFUSAL;
import static com.streamvessel.be.service.storage.OwnerAccountRefusals.MASKED_REFUSAL;
import static com.streamvessel.be.service.storage.OwnerAccountRefusals.refusal;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.controller.S3Controller;
import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.BucketMetricsService;
import com.streamvessel.be.service.RoleSessionOpener;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.upload.ShareUploadService;
import com.streamvessel.be.service.storage.RegionMismatch;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.versioning.VersioningNotSupportedException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.UUID;
import javax.net.ssl.SSLHandshakeException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class StorageExceptionAdviceTest {

    @Test
    void downloadEndpointDeclaringOctetStreamStillGetsTheJsonErrorBody() throws Exception {
        contentFailingWith(StorageException.service(
                        "NoSuchKey",
                        404,
                        "The specified key does not exist.",
                        "The specified key does not exist.",
                        null,
                        null))
                .andExpect(status().isNotFound())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.httpStatus").value(404))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("NoSuchKey"))
                .andExpect(jsonPath("$.provider.status").value(404))
                .andExpect(jsonPath("$.provider.message").value("The specified key does not exist."));
    }

    /** A 5xx would be retried by the web app five times over, for an answer that cannot change. */
    @Test
    void providerRejectionIsA422CarryingTheProvidersWords() throws Exception {
        contentFailingWith(StorageException.service(
                        "InvalidArgument",
                        400,
                        "Credential access key has length 64, should be 32",
                        "Credential access key has length 64, should be 32",
                        null,
                        null))
                .andExpect(status().isUnprocessableContent())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("InvalidArgument"))
                .andExpect(jsonPath("$.provider.status").value(400))
                .andExpect(jsonPath("$.provider.message").value("Credential access key has length 64, should be 32"));
    }

    @Test
    void codelessRejectionStillCarriesTheProvidersStatus() throws Exception {
        contentFailingWith(StorageException.service(null, 400, "HTTP 400", null, null, null))
                .andExpect(status().isUnprocessableContent())
                .andExpect(jsonPath("$.fieldErrors").isEmpty())
                .andExpect(jsonPath("$.provider.status").value(400))
                .andExpect(jsonPath("$.provider.message").doesNotExist());
    }

    @Test
    void throttlingStaysA429() throws Exception {
        contentFailingWith(StorageException.service("SlowDown", 429, "Please reduce your request rate.", null))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("SlowDown"));
    }

    @Test
    void providerFailureIsABadGateway() throws Exception {
        contentFailingWith(StorageException.service("InternalError", 500, "We encountered an internal error.", null))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("InternalError"))
                .andExpect(jsonPath("$.provider.status").value(500));
    }

    @Test
    void providerThatNeverAnswersIsABadGatewayNamingTheCause() throws Exception {
        contentFailingWith(StorageException.client(
                        StorageException.ClientCause.UNREACHABLE,
                        "Unable to execute HTTP request",
                        new SocketTimeoutException("Connect timed out")))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.httpStatus").value(502))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("serviceEndpoint"))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("StorageUnreachable"));
    }

    @Test
    void unresolvableHostKeepsTheCodeTheFrontEndAlreadyKnows() throws Exception {
        contentFailingWith(StorageException.client(true, "no such host", new UnknownHostException("nope.example")))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("UnknownHost"));
    }

    /** A role connection has two endpoints: an STS that never answered names the STS one. */
    @Test
    void anStsThatNeverAnsweredNamesTheStsEndpoint() throws Exception {
        contentFailingWith(StorageException.client(
                                StorageException.ClientCause.UNREACHABLE,
                                "timed out",
                                new SocketTimeoutException("Connect timed out"))
                        .fromSts(true))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.message").value("STS could not be reached."))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("stsEndpoint"))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("StorageUnreachable"));
    }

    /** AWS STS picked by the backend is no field the user can correct. */
    @Test
    void anStsTheUserNeverNamedNamesNoField() throws Exception {
        contentFailingWith(StorageException.client(
                                StorageException.ClientCause.UNREACHABLE,
                                "timed out",
                                new SocketTimeoutException("Connect timed out"))
                        .fromSts(false))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.fieldErrors[0].field").doesNotExist())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("StorageUnreachable"));
    }

    @Test
    void anStsWithARejectedCertificateNamesTheStsEndpoint() throws Exception {
        contentFailingWith(StorageException.client(
                                StorageException.ClientCause.TLS,
                                "handshake failed",
                                new SSLHandshakeException("PKIX path building failed"))
                        .fromSts(true))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("stsEndpoint"))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("StorageTlsFailed"));
    }

    @Test
    void aRefusedRoleNamesTheRoleArn() throws Exception {
        contentFailingWith(StorageException.service(RoleSessionOpener.ASSUME_ROLE_DENIED, 403, "denied", null)
                        .fromSts(true))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("roleArn"))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("AssumeRoleDenied"));
    }

    @Test
    void clientFailureThatNeverLeftTheServerStaysA500() throws Exception {
        contentFailingWith(StorageException.client(
                        false,
                        "Unable to marshall request to JSON: Bucket cannot be empty.",
                        new IllegalArgumentException("Bucket cannot be empty.")))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.fieldErrors").isEmpty());
    }

    @Test
    void providerRefusalIsA403CarryingTheProvidersCode() throws Exception {
        contentFailingWith(StorageException.service("AccessDenied", 403, "Access Denied", null))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.httpStatus").value(403))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("AccessDenied"));
    }

    @Test
    void codelessProviderRefusalIsStillA403() throws Exception {
        contentFailingWith(StorageException.service(null, 403, "Forbidden", null))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.fieldErrors").isEmpty());
    }

    private static ResultActions contentFailingWith(StorageException failure) throws Exception {
        StorageGateway gateway = mock(StorageGateway.class);
        when(gateway.getObject("bucket", "key")).thenThrow(failure);
        return contentThrough(gateway);
    }

    @Test
    void theOwnerReadsTheProvidersRefusalWhole() throws Exception {
        contentThrough(refusingStorage())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("AccessDenied"))
                .andExpect(jsonPath("$.provider.message").value(ARN_REFUSAL));
    }

    /** A recipient acts with the owner's credentials, so the refusal names the owner's account. */
    @Test
    void aShareRecipientReadsTheRefusalWithTheOwnersAccountMasked() throws Exception {
        contentThrough(new ScopedStorageGateway(
                        refusingStorage(), Grant.UNRESTRICTED, ScopedStorageGateway.Caller.SHARE_RECIPIENT))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("AccessDenied"))
                .andExpect(jsonPath("$.provider.status").value(403))
                .andExpect(jsonPath("$.provider.message").value(MASKED_REFUSAL));
    }

    private static StorageGateway refusingStorage() {
        StorageGateway storage = mock(StorageGateway.class);
        when(storage.getObject("bucket", "key")).thenThrow(refusal());
        return storage;
    }

    /** The content endpoint, reading through {@code gateway} the way {@code S3Service} does. */
    private static ResultActions contentThrough(StorageGateway gateway) throws Exception {
        S3Service s3Service = mock(S3Service.class);
        AuthService authService = mock(AuthService.class);
        when(authService.getS3Client(any(), eq("bucket"))).thenReturn(gateway);
        when(authService.getS3Access(any(), eq("bucket")))
                .thenReturn(new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), gateway));
        when(s3Service.getObjectContent(gateway, "bucket", "key"))
                .thenAnswer(call -> gateway.getObject("bucket", "key"));
        MockMvc mockMvc = MockMvcBuilders.standaloneSetup(new S3Controller(
                        s3Service,
                        authService,
                        mock(BucketExposureService.class),
                        mock(BucketMetricsService.class),
                        mock(ShareUploadService.class)))
                .setControllerAdvice(new StorageExceptionAdvice())
                .build();

        return mockMvc.perform(get("/api/s3/object/content")
                .param("connectionId", UUID.randomUUID().toString())
                .param("bucket", "bucket")
                .param("key", "key"));
    }

    @Test
    void aWrongRegionRefusalIsA422NamingTheRegionTheProviderWants() throws Exception {
        S3Service s3Service = mock(S3Service.class);
        AuthService authService = mock(AuthService.class);
        StorageGateway gateway = mock(StorageGateway.class);
        when(authService.getS3Client(any(), eq("bucket"))).thenReturn(gateway);
        when(authService.getS3Access(any(), eq("bucket")))
                .thenReturn(new AuthService.StorageAccess(ConnectionAccess.asOwner(new S3ConnectionEntity()), gateway));
        when(s3Service.getObjectContent(gateway, "bucket", "key"))
                .thenThrow(StorageException.service(
                        "AccessDenied", 401, "wrong region", null, new RegionMismatch("us-east-1", "eu-cz-1")));
        MockMvc mockMvc = MockMvcBuilders.standaloneSetup(new S3Controller(
                        s3Service,
                        authService,
                        mock(BucketExposureService.class),
                        mock(BucketMetricsService.class),
                        mock(ShareUploadService.class)))
                .setControllerAdvice(new StorageExceptionAdvice())
                .build();

        mockMvc.perform(get("/api/s3/object/content")
                        .param("connectionId", UUID.randomUUID().toString())
                        .param("bucket", "bucket")
                        .param("key", "key"))
                .andExpect(status().isUnprocessableContent())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("region"))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("WrongRegion"))
                .andExpect(jsonPath("$.regionMismatch.signedRegion").value("us-east-1"))
                .andExpect(jsonPath("$.regionMismatch.expectedRegion").value("eu-cz-1"));
    }

    /** A read or copy pinned to a source ETag that moved: the caller sent no If-Match, so no WriteConflict. */
    @Test
    void a412OutsideAConditionalWriteStaysARefusal() throws Exception {
        contentFailingWith(StorageException.service("PreconditionFailed", 412, "At least one condition failed", null))
                .andExpect(status().isUnprocessableContent())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("PreconditionFailed"));
    }

    @Test
    void anOperationTheProviderDoesNotImplementIsNotRetriedAsATemporaryFailure() throws Exception {
        contentFailingWith(StorageException.service("NotImplemented", 501, "Not implemented", null))
                .andExpect(status().isUnprocessableContent())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("NotImplemented"));
    }

    @Test
    void anUntrustedCertificateIsNamedRatherThanCalledUnreachable() throws Exception {
        contentFailingWith(StorageException.client(
                        StorageException.ClientCause.TLS,
                        "Unable to execute HTTP request",
                        new SSLHandshakeException("PKIX path building failed")))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("StorageTlsFailed"));
    }

    @Test
    void turningVersioningOnWhereTheStorageHasNoneIsA422WithItsOwnCode() {
        StorageException refusal =
                StorageException.service("NotImplemented", 501, "PutBucketVersioning not implemented", null);

        var answer = new StorageExceptionAdvice()
                .handle(
                        new VersioningNotSupportedException(refusal),
                        new MockHttpServletRequest("POST", "/api/s3/connections/c/versioning"));

        assertThat(answer.getStatusCode().value()).isEqualTo(422);
        assertThat(((CodedErrorResponse) answer.getBody()).getErrorCode()).isEqualTo("VersioningNotSupported");
        assertThat(answer.getBody().getFieldErrors().getFirst().getErrorCode()).isEqualTo("VersioningNotSupported");
        assertThat(answer.getBody().getProvider().status()).isEqualTo(501);
    }

    @Test
    @ExtendWith(OutputCaptureExtension.class)
    void aRelayedLinkIsNotWrittenToTheLog(CapturedOutput log) {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/be/azure/blob/sealed-ticket");
        request.setContextPath("/be");

        new StorageExceptionAdvice().handle(StorageException.service("AccessDenied", 403, "no", null), request);

        assertThat(log.getAll()).contains("GET /be/azure/blob/[link]").doesNotContain("sealed-ticket");
    }
}
