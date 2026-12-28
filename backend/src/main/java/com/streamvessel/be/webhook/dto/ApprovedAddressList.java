package com.streamvessel.be.webhook.dto;

import java.util.List;

/** {@code GET /api/webhooks/addresses}, by host. */
public record ApprovedAddressList(List<ApprovedAddressResponse> items) {}
