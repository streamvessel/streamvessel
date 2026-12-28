package com.streamvessel.be.service.share;

/** Whether a grant emails the invitation, and under which limit. */
public enum InvitationMail {
    /** Nothing new for the recipient: accepted, declined, or already emailed this invitation. */
    NOT_DUE,
    /** This grant created the invitation. No daily limit. */
    FIRST_INVITATION,
    /**
     * The invitation again: shared again after removing everything, or a grant retrying one whose
     * email never got through. Counted against the daily resends, like Resend.
     */
    REPEAT_INVITATION
}
