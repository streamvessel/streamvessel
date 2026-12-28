package com.streamvessel.be.service.share;

/**
 * What {@link ConnectionShareService#revoke} deleted, plus the recipient's effective access to the
 * connection immediately before the delete — across every scope they hold, not just the deleted
 * row. Captured there because it is the only place it still can be: the row is gone from the
 * database by the time {@link ConnectionShareService#describeChangeNotification} runs.
 */
public record Revocation(GrantedShare granted, Grant before) {}
