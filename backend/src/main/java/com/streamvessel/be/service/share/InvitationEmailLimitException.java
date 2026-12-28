package com.streamvessel.be.service.share;

import java.time.Instant;
import lombok.Getter;

/**
 * A resend refused because the pair's resends for today are used up. The share stays valid; only
 * the email is refused.
 */
@Getter
public class InvitationEmailLimitException extends RuntimeException {
    public static final String ERROR_CODE = "InvitationResendsUsedUpToday";

    private final Instant resendAvailableAt;

    public InvitationEmailLimitException(Instant resendAvailableAt) {
        super("Invitation resends used up until " + resendAvailableAt);
        this.resendAvailableAt = resendAvailableAt;
    }
}
