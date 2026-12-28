package com.streamvessel.be.webhook;

import java.time.Instant;
import java.util.Collection;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface WebhookEventRepository extends JpaRepository<WebhookEvent, String> {

    @Modifying
    @Query("""
            delete from WebhookEvent e
            where e.createdAt < :before
              and not exists (select 1 from WebhookDelivery d where d.eventId = e.id)""")
    int deleteUnusedCreatedBefore(@Param("before") Instant before);

    /** The events these subscriptions' deliveries carry; run before the deliveries are deleted. */
    @Modifying
    @Query("""
            delete from WebhookEvent e where e.id in (
                select d.eventId from WebhookDelivery d where d.subscriptionId in :ids)""")
    void deleteAllByDeliveryOfSubscriptionIn(@Param("ids") Collection<UUID> ids);
}
