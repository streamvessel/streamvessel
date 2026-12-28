package com.streamvessel.be.mcp.token.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.streamvessel.be.mcp.token.McpTokenScope;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.UUID;

/**
 * One place a token may operate. Omit {@code bucket} for every bucket the connection reaches, and
 * {@code keyPrefix} for the whole bucket; naming a prefix without a bucket is refused, since it
 * would mean that folder in every bucket at once.
 *
 * Carries no permission: the token's one set of file permissions applies to all of its scopes.
 *
 * @param id the stored row's id, for {@code DELETE .../scopes/{scopeId}}; ignored in a request
 */
public record McpTokenScopeDto(
        @NotNull UUID connectionId,
        @Size(max = 255) String bucket,
        @Size(max = 1024) String keyPrefix,
        @JsonInclude(JsonInclude.Include.NON_NULL) UUID id) {

    /**
     * The row this place already is, for places validated before they were stored: the inverse of
     * {@link #from}, checking and normalising nothing. Places from a request go through
     * {@code TokenScopeRows} instead.
     */
    public McpTokenScope toUncheckedRow() {
        McpTokenScope row = new McpTokenScope();
        row.setConnectionId(connectionId);
        row.setBucket(bucket == null ? "" : bucket);
        row.setKeyPrefix(keyPrefix == null ? "" : keyPrefix);
        return row;
    }

    public static McpTokenScopeDto from(McpTokenScope scope) {
        return new McpTokenScopeDto(
                scope.getConnectionId(),
                scope.getBucket().isEmpty() ? null : scope.getBucket(),
                scope.getKeyPrefix().isEmpty() ? null : scope.getKeyPrefix(),
                scope.getId());
    }
}
