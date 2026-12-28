package com.streamvessel.be.webhook;

import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface WebhookActivityRepository extends JpaRepository<WebhookActivity, UUID> {

    List<WebhookActivity> findAllBySubscriptionIdOrderByAtDesc(UUID subscriptionId, Limit limit);

    @Modifying
    @Query("delete from WebhookActivity a where a.subscriptionId in :ids")
    void deleteAllBySubscriptionIdIn(@Param("ids") Collection<UUID> ids);
}
