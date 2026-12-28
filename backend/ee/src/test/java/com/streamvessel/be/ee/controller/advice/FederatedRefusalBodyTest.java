package com.streamvessel.be.ee.controller.advice;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.ee.provider.federation.BucketNotResolvedException;
import com.streamvessel.be.ee.provider.federation.FederatedSignInRequiredException;
import com.streamvessel.be.ee.provider.federation.ProviderPolicyMissingException;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessRevokedException;
import com.streamvessel.be.ee.provider.lookup.ProviderLookupFailedException;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.ProviderError;
import com.streamvessel.be.service.storage.StorageException;
import java.io.IOException;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * The exact bytes of each refusal only a provider's dedicated install gives, as the whole application
 * answers it. Clients read these bodies, so a change here is a change to the API.
 */
@SpringBootTest(classes = StreamVesselApplication.class, properties = "app.enterprise.enabled=true")
class FederatedRefusalBodyTest {

    private static final UUID CONNECTION_ID = UUID.fromString("11111111-2222-3333-4444-555555555555");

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
                Arguments.of("federatedSignInRequired", new FederatedSignInRequiredException(7), 409, """
                {"connectionId":null,"errorCode":"FederatedSignInRequired","exception":null,"fieldErrors":[{"errorCode":"FederatedSignInRequired","field":"connection"}],"httpStatus":409,"message":"Your sign-in through your storage provider has ended. Open Stream Vessel from your provider's console to sign in again.","provider":null,"regionMismatch":null}"""),
                Arguments.of("providerPolicyMissing", new ProviderPolicyMissingException("did not resolve"), 403, """
                {"connectionId":null,"errorCode":"ProviderPolicyMissing","exception":null,"fieldErrors":[{"errorCode":"ProviderPolicyMissing","field":"connection"}],"httpStatus":403,"message":"A policy your storage provider gives you no longer exists. Ask your provider's administrator.","provider":null,"regionMismatch":null}"""),
                Arguments.of(
                        "bucketNotResolved",
                        new BucketNotResolvedException(
                                BucketNotResolvedException.Reason.ACCESS_DENIED,
                                CONNECTION_ID,
                                new ProviderError(403, "Access Denied.")),
                        403,
                        """
                {"connectionId":"11111111-2222-3333-4444-555555555555","errorCode":"AccessDenied","exception":null,"fieldErrors":[{"errorCode":"AccessDenied","field":"bucket"}],"httpStatus":403,"message":"Your storage provider refused access to this bucket.","provider":{"status":403,"message":"Access Denied."},"regionMismatch":null}"""),
                Arguments.of(
                        "federatedAccessRevoked",
                        new FederatedAccessRevokedException(
                                "carol", FederatedAccessRevokedException.Reason.USER_DISABLED),
                        403,
                        """
                {"connectionId":null,"errorCode":"FederatedAccessRevoked","exception":null,"fieldErrors":[{"errorCode":"FederatedAccessRevoked","field":null}],"httpStatus":403,"message":"Your storage provider no longer gives you access. Ask your provider's administrator.","provider":null,"regionMismatch":null}"""),
                Arguments.of(
                        "lookupUnreachable",
                        ProviderLookupFailedException.unreachable("the user list", new IOException("refused")),
                        502,
                        """
                {"connectionId":null,"errorCode":"StorageUnreachable","exception":null,"fieldErrors":[{"errorCode":"StorageUnreachable","field":null}],"httpStatus":502,"message":"Your storage provider could not be reached. Try again in a moment.","provider":null,"regionMismatch":null}"""),
                Arguments.of(
                        "lookupRefused",
                        ProviderLookupFailedException.lookupRefused("the user list", 403, "AccessDenied"),
                        403,
                        """
                {"connectionId":null,"errorCode":"ProviderLookupRefused","exception":null,"fieldErrors":[{"errorCode":"ProviderLookupRefused","field":null}],"httpStatus":403,"message":"Your storage provider's settings block access for now. Ask your provider's administrator.","provider":null,"regionMismatch":null}"""),
                Arguments.of(
                        "lookupUnexpected",
                        ProviderLookupFailedException.unexpected("the group list", 200, ""),
                        502,
                        """
                {"connectionId":null,"errorCode":"ProviderLookupFailed","exception":null,"fieldErrors":[{"errorCode":"ProviderLookupFailed","field":null}],"httpStatus":502,"message":"Your storage provider answered in a way Stream Vessel did not expect.","provider":null,"regionMismatch":null}"""),
                Arguments.of(
                        "lookupUnreachableOverAStorageFailure",
                        ProviderLookupFailedException.unreachable(
                                "the trade", StorageException.client(false, "refused", null)),
                        502,
                        """
                {"connectionId":null,"errorCode":"StorageUnreachable","exception":null,"fieldErrors":[{"errorCode":"StorageUnreachable","field":null}],"httpStatus":502,"message":"Your storage provider could not be reached. Try again in a moment.","provider":null,"regionMismatch":null}"""));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("refusals")
    void theBodyIsExactlyThis(String name, RuntimeException thrown, int status, String body) throws Exception {
        when(connections.getAccessibleBuckets(any())).thenThrow(thrown);

        var response = mvc.perform(get("/api/s3/connections/" + CONNECTION_ID + "/buckets"))
                .andReturn()
                .getResponse();

        assertThat(response.getContentAsString()).isEqualTo(body);
        assertThat(response.getStatus()).isEqualTo(status);
        assertThat(response.getContentType()).isEqualTo(MediaType.APPLICATION_JSON_VALUE);
    }
}
