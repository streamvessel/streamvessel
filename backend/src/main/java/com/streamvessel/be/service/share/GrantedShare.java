package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.ShareRecipientEntity;
import java.time.Instant;

/**
 * A grant plus the notification state of the person it was granted to, whether this grant should
 * mail them the invitation, and when they first accepted, if ever.
 */
public record GrantedShare(
        ConnectionShareEntity share,
        ShareRecipientEntity recipient,
        InvitationMail invitationMail,
        Instant acceptedAt) {}
