package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.controller.dto.error.ProviderErrorDto;
import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.controller.dto.settings.TestConnectionResultDto;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.CorsOutcome;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.StorageItemService;
import com.streamvessel.be.service.account.ConnectionGrants;
import com.streamvessel.be.service.account.InvalidConnectionFieldException;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.model.Bucket;
import com.streamvessel.be.service.model.ConnectionTestResult;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.ProviderError;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * Unit test for S3ConnectionController's checkConnection branch: success -> 200 + the
 * mode-discriminated envelope, and each S3 error code -> 422 + the mapped field error.
 * Calls the controller directly with a mocked service. (The e2e harness routes
 * all S3 calls to MiniStack, bypassing real credential/endpoint validation, so
 * this mapping cannot be provoked over the socket and is verified here instead.)
 */
class S3ConnectionCheckMappingTest {

    private final S3ConnectionService s3ConnectionService = mock(S3ConnectionService.class);
    private final AuthService authService = mock(AuthService.class);
    private final S3ConnectionController controller = new S3ConnectionController(
            authService,
            s3ConnectionService,
            mock(ConnectionShareService.class),
            mock(ConnectionGrants.class),
            mock(StorageItemService.class));

    private S3ConnectionDto dto() {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setAccessKey("k");
        dto.setSecretKey("s");
        dto.setServiceEndpoint("https://x");
        dto.setConnectionName("n");
        return dto;
    }

    private void stubUser() {
        User user = new User();
        user.setId(1L);
        when(authService.getUser()).thenReturn(user);
    }

    @Test
    void checkConnection_unscoped_returnsTheBucketsInTheEnvelope() {
        stubUser();
        Bucket bucket = Bucket.builder().name("my-bucket").build();
        when(s3ConnectionService.checkS3Connection(anyLong(), any()))
                .thenReturn(ConnectionTestResult.unscoped(List.of(bucket)));

        ResponseEntity<?> resp = controller.createS3Connection(dto(), true, new MockHttpServletRequest());

        assertThat(resp.getStatusCode().value()).isEqualTo(200);
        assertThat(resp.getBody())
                .isEqualTo(new TestConnectionResultDto("unscoped", List.of(bucket), null, null, null, null));
    }

    /**
     * The bucket and prefix come back so the web app can root its explorer without a listing, and
     * the bucket's CORS state so the form can say whether a browser may reach it.
     */
    @Test
    void checkConnection_scoped_returnsTheProbedBucketAndPrefix() {
        stubUser();
        when(s3ConnectionService.checkS3Connection(anyLong(), any()))
                .thenReturn(ConnectionTestResult.scoped(
                        "my-bucket", "team/", CorsOutcome.failed("my-bucket", "AccessDenied")));

        ResponseEntity<?> resp = controller.createS3Connection(dto(), true, new MockHttpServletRequest());

        assertThat(resp.getStatusCode().value()).isEqualTo(200);
        assertThat(resp.getBody())
                .isEqualTo(new TestConnectionResultDto(
                        "scoped", null, "my-bucket", "team/", CorsStatus.FAILED, "AccessDenied"));
    }

    /**
     * A whole-bucket scope keeps an empty prefix rather than dropping the field: the client
     * distinguishes the two modes by {@code mode}, and an absent prefix would read as a bug.
     */
    @Test
    void checkConnection_scopedToAWholeBucket_keepsAnEmptyPrefix() {
        stubUser();
        when(s3ConnectionService.checkS3Connection(anyLong(), any()))
                .thenReturn(ConnectionTestResult.scoped(
                        "my-bucket", "", CorsOutcome.of("my-bucket", CorsStatus.CONFIGURED)));

        ResponseEntity<?> resp = controller.createS3Connection(dto(), true, new MockHttpServletRequest());

        assertThat(((TestConnectionResultDto) resp.getBody()).prefix()).isEmpty();
    }

    /** The probe knows which of two identical AccessDenied errors it hit; the code alone does not. */
    @Test
    void checkConnection_probeAttributedFailure_keepsTheFieldTheProbeChose() {
        stubUser();
        when(s3ConnectionService.checkS3Connection(anyLong(), any()))
                .thenReturn(ConnectionTestResult.failure("PrefixForbidden", "bucketPath"));

        ResponseEntity<?> resp = controller.createS3Connection(dto(), true, new MockHttpServletRequest());

        assertThat(resp.getStatusCode().value()).isEqualTo(422);
        ErrorResponse body = (ErrorResponse) resp.getBody();
        assertThat(body.getFieldErrors().getFirst().getErrorCode()).isEqualTo("PrefixForbidden");
        assertThat(body.getFieldErrors().getFirst().getField()).isEqualTo("bucketPath");
    }

    @Test
    void checkConnection_providerRefusal_carriesTheProvidersAnswer() {
        stubUser();
        when(s3ConnectionService.checkS3Connection(anyLong(), any()))
                .thenReturn(ConnectionTestResult.failure(
                        "InvalidArgument", null, new ProviderError(400, "Credential access key has length 64")));

        ResponseEntity<?> resp = controller.createS3Connection(dto(), true, new MockHttpServletRequest());

        ErrorResponse body = (ErrorResponse) resp.getBody();
        assertThat(body.getFieldErrors().getFirst().getField()).isNull();
        assertThat(body.getProvider()).isEqualTo(new ProviderErrorDto(400, "Credential access key has length 64"));
    }

    private void mapsCodeToField(String errorCode, String expectedField) {
        stubUser();
        when(s3ConnectionService.checkS3Connection(anyLong(), any()))
                .thenReturn(ConnectionTestResult.failure(errorCode));

        ResponseEntity<?> resp = controller.createS3Connection(dto(), true, new MockHttpServletRequest());

        assertThat(resp.getStatusCode().value()).isEqualTo(422);
        ErrorResponse body = (ErrorResponse) resp.getBody();
        assertThat(body.getFieldErrors().get(0).getErrorCode()).isEqualTo(errorCode);
        assertThat(body.getFieldErrors().get(0).getField()).isEqualTo(expectedField);
    }

    @Test
    void invalidAccessKeyId_mapsToAccessKey() {
        mapsCodeToField("InvalidAccessKeyId", "accessKey");
    }

    @Test
    void signatureDoesNotMatch_mapsToSecretKey() {
        mapsCodeToField("SignatureDoesNotMatch", "secretKey");
    }

    @Test
    void noSuchBucket_mapsToBucket() {
        mapsCodeToField("NoSuchBucket", "bucket");
    }

    @Test
    void unknownHost_mapsToServiceEndpoint() {
        mapsCodeToField("UnknownHost", "serviceEndpoint");
    }

    @Test
    void accessDenied_mapsToBucket() {
        mapsCodeToField("AccessDenied", "bucket");
    }

    @Test
    void authorizationHeaderMalformed_mapsToRegion() {
        mapsCodeToField("AuthorizationHeaderMalformed", "region");
    }

    private static final String BODY = """
            {"connectionName": "n", "accessKey": "k", "serviceEndpoint": "https://x", "region": "evil.example.com"}
            """;

    private static final InvalidConnectionFieldException INVALID_REGION =
            new InvalidConnectionFieldException("region", "InvalidRegion", "The region must be a region name");

    @Test
    void anInvalidRegionOnTheConnectionTestIsA400OnTheRegionField() throws Exception {
        stubUser();
        when(s3ConnectionService.checkS3Connection(anyLong(), any())).thenThrow(INVALID_REGION);
        MockMvc mockMvc = MockMvcBuilders.standaloneSetup(controller).build();

        mockMvc.perform(post("/api/s3/connections")
                        .param("checkConnection", "true")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(BODY))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("region"))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("InvalidRegion"));
    }

    @Test
    void anInvalidRegionOnAnUpdateIsA400OnTheRegionField() throws Exception {
        stubUser();
        when(s3ConnectionService.updateConnection(anyLong(), any(), any(), any()))
                .thenThrow(INVALID_REGION);
        MockMvc mockMvc = MockMvcBuilders.standaloneSetup(controller).build();

        mockMvc.perform(put("/api/s3/connections/" + UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(BODY))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("region"))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("InvalidRegion"));
    }
}
