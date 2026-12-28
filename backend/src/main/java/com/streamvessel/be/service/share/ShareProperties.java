package com.streamvessel.be.service.share;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * Defaults live here and nowhere else — {@code @DefaultValue} keeps each property optional, so an
 * unset environment degrades to the documented value instead of failing startup.
 *
 * <p>Grant-path ceilings refuse with 429 before anything is written; notify-path ceilings suppress
 * a notification for a grant that already succeeded.
 *
 * @param maxNewRecipientsPerHour            new ledger rows one owner may create in an hour
 * @param maxConnectionsPerOwnerPerRecipient connections one owner may <em>currently</em> share with
 *                                           one address — live shares, so a revoke frees a slot
 * @param maxInvitationResendsPerDay         times one owner may email one address the invitation to
 *                                           one connection again (Resend, or sharing again after
 *                                           removing everything) in a 24-hour window
 * @param maxInvitationsPerPair              times one owner may re-invite one address to one
 *                                           connection, counted only by a DECLINED to PENDING flip;
 *                                           refused silently, never with a 429
 * @param newRecipientsPerHourAlarm          global new-row rate that sends a digest. Deliberately
 *                                           never a refusal: signup is open, so a global 429 would
 *                                           let a handful of throwaway accounts break first-time
 *                                           sharing for every user
 * @param maxNotificationsPerRecipientPerDay sends at one address in 24h, across every owner
 * @param maxNotificationsPerHour            global mail budget
 */
@ConfigurationProperties(prefix = "app.share")
public record ShareProperties(
        @DefaultValue("10") int maxNewRecipientsPerHour,
        @DefaultValue("25") int maxConnectionsPerOwnerPerRecipient,
        @DefaultValue("5") int maxInvitationsPerPair,
        @DefaultValue("5") int maxInvitationResendsPerDay,
        @DefaultValue("500") int newRecipientsPerHourAlarm,
        @DefaultValue("5") int maxNotificationsPerRecipientPerDay,
        @DefaultValue("100") int maxNotificationsPerHour) {

    public ShareProperties {
        requireFitsSmallint("max-invitations-per-pair", maxInvitationsPerPair);
        requireFitsSmallint("max-invitation-resends-per-day", maxInvitationResendsPerDay);
    }

    /** The per-pair ceilings are compared against SMALLINT columns and are narrowed to {@code
     *  short} to do it. Out of range they wrap, and a wrapped negative ceiling refuses every
     *  notification silently, so refuse to start instead. */
    private static void requireFitsSmallint(String key, int value) {
        if (value < 0 || value > Short.MAX_VALUE) {
            throw new IllegalArgumentException(
                    "app.share.%s must be between 0 and %d, but was %d".formatted(key, Short.MAX_VALUE, value));
        }
    }
}
