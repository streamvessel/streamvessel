package com.streamvessel.be.ee.provider.federation;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.controller.advice.RefusalAdvice;
import com.streamvessel.be.controller.advice.StorageExceptionAdvice;
import com.streamvessel.be.ee.controller.advice.FederatedRefusalAdvice;
import com.streamvessel.be.ee.provider.federation.BucketNotResolvedException.Reason;
import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.storage.ProviderError;
import com.streamvessel.be.service.storage.StorageException;
import java.time.Clock;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** The wire shapes the web app's {@code /open} reads. */
class FederatedBucketControllerTest {

    private static final long USER_ID = 5100L;
    private static final UUID CONNECTION_ID = UUID.randomUUID();

    private final AuthService authService = mock(AuthService.class);
    private final FederatedBucketResolver resolver = mock(FederatedBucketResolver.class);

    private final MockMvc mockMvc = MockMvcBuilders.standaloneSetup(
                    new FederatedBucketController(authService, resolver))
            .setControllerAdvice(
                    new FederatedRefusalAdvice(), new RefusalAdvice(Clock.systemUTC()), new StorageExceptionAdvice())
            .build();

    @BeforeEach
    void signedIn() {
        User user = new User();
        user.setId(USER_ID);
        when(authService.getUser()).thenReturn(user);
    }

    @Test
    void foundAnswersTheConnectionId() throws Exception {
        when(resolver.resolve(USER_ID, "photos", "home/carol/")).thenReturn(CONNECTION_ID);

        resolve()
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connectionId").value(CONNECTION_ID.toString()));
    }

    @ParameterizedTest
    @EnumSource(Reason.class)
    void eachRefusalAnswersItsStatusCodeAndField(Reason reason) throws Exception {
        when(resolver.resolve(anyLong(), anyString(), any()))
                .thenThrow(new BucketNotResolvedException(reason, CONNECTION_ID, new ProviderError(403, "Denied.")));

        resolve()
                .andExpect(status().is(reason.status().value()))
                .andExpect(jsonPath("$.errorCode").value(reason.errorCode()))
                .andExpect(jsonPath("$.connectionId").value(CONNECTION_ID.toString()))
                .andExpect(jsonPath("$.fieldErrors[0].field").value(reason.field()))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value(reason.errorCode()))
                .andExpect(jsonPath("$.provider.message").value("Denied."));
    }

    @Test
    void keysNotYetAvailableAreA503() throws Exception {
        when(resolver.resolve(anyLong(), anyString(), any()))
                .thenThrow(new FederatedKeysUnavailableException(CONNECTION_ID));

        resolve()
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.errorCode").value("FederatedKeysUnavailable"));
    }

    @Test
    void aProviderThatNeverAnsweredIsA502() throws Exception {
        when(resolver.resolve(anyLong(), anyString(), any()))
                .thenThrow(StorageException.client(StorageException.ClientCause.UNREACHABLE, "timed out", null));

        resolve()
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("StorageUnreachable"));
    }

    private ResultActions resolve() throws Exception {
        return mockMvc.perform(post(FederatedBucketController.BASE + "/resolve")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"bucket\":\"photos\",\"prefix\":\"home/carol/\"}"));
    }
}
