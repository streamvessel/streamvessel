package com.streamvessel.be.controller.advice;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.provider.federation.FederatedConnectionLockedException;
import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.BucketCreationException;
import com.streamvessel.be.service.BucketMetricsException;
import com.streamvessel.be.service.MultipartUploadException;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.InvitationEmailLimitException;
import com.streamvessel.be.service.versioning.ScopedConnectionException;
import java.time.Instant;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * The exact bytes of each refusal, as the whole application answers it. Clients read these bodies, so
 * a change here is a change to the API.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
class RefusalBodyTest {

    private static final UUID CONNECTION_ID = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final String BUCKETS_PATH = "/api/s3/connections/" + CONNECTION_ID + "/buckets";

    @Autowired
    private WebApplicationContext context;

    @MockitoBean
    private AuthService authService;

    @MockitoBean
    private ConnectionShareService shares;

    @MockitoBean
    private S3ConnectionService connections;

    private MockMvc mvc;

    @BeforeEach
    void signInAndBuildMvc() {
        User user = new User();
        user.setId(1L);
        when(authService.getUser()).thenReturn(user);
        mvc = MockMvcBuilders.webAppContextSetup(context).build();
    }

    static Stream<Arguments> refusals() {
        return Stream.of(
                Arguments.of("scopedConnection", new ScopedConnectionException(), 403, """
                {"connectionId":null,"errorCode":"ScopedConnection","exception":null,"fieldErrors":[{"errorCode":"ScopedConnection","field":"bucket"}],"httpStatus":403,"message":"This connection reaches one folder of the bucket, and this setting changes the whole bucket.","provider":null,"regionMismatch":null}"""),
                Arguments.of(
                        "federatedConnectionLocked", new FederatedConnectionLockedException(CONNECTION_ID), 403, """
                {"connectionId":"11111111-2222-3333-4444-555555555555","errorCode":"FederatedConnectionLocked","exception":null,"fieldErrors":[{"errorCode":"FederatedConnectionLocked","field":"connection"}],"httpStatus":403,"message":"Your storage provider manages this connection, so it cannot be changed or removed here.","provider":null,"regionMismatch":null}"""),
                Arguments.of(
                        "federatedKeysUnavailable", new FederatedKeysUnavailableException(CONNECTION_ID), 503, """
                {"connectionId":"11111111-2222-3333-4444-555555555555","errorCode":"FederatedKeysUnavailable","exception":null,"fieldErrors":[{"errorCode":"FederatedKeysUnavailable","field":"connection"}],"httpStatus":503,"message":"Keys for this connection could not be fetched from your storage provider.","provider":null,"regionMismatch":null}"""),
                Arguments.of("invitationEmailLimit", new InvitationEmailLimitException(Instant.EPOCH), 429, """
                {"connectionId":null,"errorCode":"InvitationResendsUsedUpToday","exception":null,"fieldErrors":[],"httpStatus":429,"message":"The invitation was not emailed: it has been sent the most times allowed today. The share stays active.","provider":null,"regionMismatch":null}"""),
                Arguments.of("secretDecryption", SecretDecryptionException.forConnection(CONNECTION_ID), 409, """
                {"connectionId":"11111111-2222-3333-4444-555555555555","errorCode":"SecretKeyUnreadable","exception":null,"fieldErrors":[{"errorCode":"SecretKeyUnreadable","field":"secretKey"}],"httpStatus":409,"message":"The stored secret key for this connection could not be read. Please re-enter it.","provider":null,"regionMismatch":null}"""),
                Arguments.of(
                        "multipartUpload",
                        new MultipartUploadException(HttpStatus.BAD_REQUEST, "EntityTooSmall"),
                        400,
                        """
                {"status":400,"error":"Bad Request","s3ErrorCode":"EntityTooSmall"}"""),
                Arguments.of(
                        "bucketMetrics",
                        new BucketMetricsException(
                                HttpStatus.CONFLICT, "CloudWatch has no figure for this bucket in eu-west-1."),
                        409,
                        """
                {"status":409,"error":"Conflict","message":"CloudWatch has no figure for this bucket in eu-west-1."}"""));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("refusals")
    void theBodyIsExactlyThis(String name, RuntimeException thrown, int status, String body) throws Exception {
        when(connections.getAccessibleBuckets(any())).thenThrow(thrown);

        assertAnswer(mvc.perform(get(BUCKETS_PATH)).andReturn().getResponse(), status, body);
    }

    @Test
    void aRefusedResendSaysWhenToTryAgain() throws Exception {
        when(connections.getAccessibleBuckets(any())).thenThrow(new InvitationEmailLimitException(Instant.EPOCH));

        MockHttpServletResponse response =
                mvc.perform(get(BUCKETS_PATH)).andReturn().getResponse();

        assertThat(response.getHeader(HttpHeaders.RETRY_AFTER)).isEqualTo("1");
    }

    @Test
    void aRefusedBucketCreationIsExactlyThis() throws Exception {
        when(connections.createBucket(any(), any(), any(), any()))
                .thenThrow(new BucketCreationException(HttpStatus.CONFLICT, "BucketAlreadyExists"));

        assertAnswer(
                mvc.perform(post(BUCKETS_PATH)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"name\":\"taken\"}"))
                        .andReturn()
                        .getResponse(),
                409,
                """
                {"status":409,"error":"Conflict","s3ErrorCode":"BucketAlreadyExists"}""");
    }

    private static void assertAnswer(MockHttpServletResponse response, int status, String body) throws Exception {
        assertThat(response.getContentAsString()).isEqualTo(body);
        assertThat(response.getStatus()).isEqualTo(status);
        assertThat(response.getContentType()).isEqualTo(MediaType.APPLICATION_JSON_VALUE);
    }
}
