package com.streamvessel.be.controller.dto.settings;

import com.streamvessel.be.service.CorsOutcome;
import java.util.List;

/**
 * The body of a successful POST /api/s3/connections. Carries the connection because a client that
 * has just created one otherwise has to re-list and match on name, which is ambiguous whenever two
 * connections share one — and moving a device connection into the account needs the new id to
 * rewrite its per-connection state to.
 */
public record CreatedConnectionDto(S3ConnectionDto connection, List<CorsOutcome> corsOutcomes) {}
