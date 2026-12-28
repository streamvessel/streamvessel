package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import java.util.List;

/**
 * A connection someone else shared with the caller. {@code shares} are the raw rows, as the owner
 * chose them; {@code grant} is what those rows amount to once narrowed to the connection's own
 * scope. The two differ whenever the connection was narrowed after a share was made, so anything
 * describing what the caller may actually do reads the grant.
 */
public record SharedConnection(
        S3ConnectionEntity connection, String ownerEmail, List<ConnectionShareEntity> shares, Grant grant) {}
