package com.streamvessel.be.controller;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.advice.RefusalAdvice;
import com.streamvessel.be.controller.dto.BucketCreationErrorResponse;
import com.streamvessel.be.controller.dto.settings.CreateBucketRequest;
import com.streamvessel.be.controller.dto.settings.CreatedBucketDto;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.BucketCreationException;
import com.streamvessel.be.service.StorageItemService;
import com.streamvessel.be.service.account.ConnectionGrants;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.time.Clock;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;

class S3ConnectionControllerCreateBucketTest {

    private static final UUID CONNECTION_ID = UUID.randomUUID();

    private final S3ConnectionService s3ConnectionService = mock(S3ConnectionService.class);
    private final AuthService authService = mock(AuthService.class);
    private final S3ConnectionController controller = new S3ConnectionController(
            authService,
            s3ConnectionService,
            mock(ConnectionShareService.class),
            mock(ConnectionGrants.class),
            mock(StorageItemService.class));
    private final CreateBucketRequest body = new CreateBucketRequest("new-bucket", "eu-west-2");

    @BeforeEach
    void signedIn() {
        User user = new User();
        user.setId(1L);
        when(authService.getUser()).thenReturn(user);
    }

    @Test
    void theRequestsOriginIsPassedThrough() {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.addHeader(HttpHeaders.ORIGIN, HTTPS_APP_STREAMVESSEL_TEST);
        CreatedBucketDto created = new CreatedBucketDto("new-bucket", "eu-west-2", null);
        when(s3ConnectionService.createBucket(1L, CONNECTION_ID, body, HTTPS_APP_STREAMVESSEL_TEST))
                .thenReturn(created);

        assertThat(controller.createBucket(CONNECTION_ID, body, request)).isEqualTo(created);
    }

    @Test
    void noOriginIsPassedAsNull() {
        controller.createBucket(CONNECTION_ID, body, new MockHttpServletRequest());

        verify(s3ConnectionService).createBucket(1L, CONNECTION_ID, body, null);
    }

    @Test
    void aRefusalAnswersItsStatusAndCode() {
        ResponseEntity<BucketCreationErrorResponse> response = new RefusalAdvice(Clock.systemUTC())
                .bucketCreation(new BucketCreationException(HttpStatus.CONFLICT, "BucketAlreadyExists"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(response.getBody())
                .isEqualTo(new BucketCreationErrorResponse(409, "Conflict", "BucketAlreadyExists"));
    }

    @Test
    void aStatusSpringHasNoNameForStillAnswers() {
        ResponseEntity<BucketCreationErrorResponse> response = new RefusalAdvice(Clock.systemUTC())
                .bucketCreation(new BucketCreationException(HttpStatusCode.valueOf(499), "Odd"));

        assertThat(response.getStatusCode().value()).isEqualTo(499);
        assertThat(response.getBody()).isEqualTo(new BucketCreationErrorResponse(499, "499", "Odd"));
    }
}
