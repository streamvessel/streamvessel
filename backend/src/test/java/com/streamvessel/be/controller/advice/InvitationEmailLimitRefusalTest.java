package com.streamvessel.be.controller.advice;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.service.share.InvitationEmailLimitException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;

class InvitationEmailLimitRefusalTest {

    private final Clock clock = Clock.fixed(Instant.parse("2026-12-15T10:00:00Z"), ZoneOffset.UTC);
    private final RefusalAdvice advice = new RefusalAdvice(clock);

    @Test
    void theDailyLimitSaysWhenToTryAgain() {
        var response = advice.invitationEmailLimit(
                new InvitationEmailLimitException(clock.instant().plus(Duration.ofHours(3))));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(response.getHeaders().getFirst(HttpHeaders.RETRY_AFTER)).isEqualTo("10800");
        CodedErrorResponse body = (CodedErrorResponse) response.getBody();
        assertThat(body.getErrorCode()).isEqualTo("InvitationResendsUsedUpToday");
        assertThat(body.getMessage()).contains("The share stays active");
    }
}
