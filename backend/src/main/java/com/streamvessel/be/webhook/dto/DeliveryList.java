package com.streamvessel.be.webhook.dto;

import java.util.List;

/** {@code GET /api/webhooks/{id}/deliveries}: the latest 20, newest first. */
public record DeliveryList(List<DeliveryResponse> items) {}
