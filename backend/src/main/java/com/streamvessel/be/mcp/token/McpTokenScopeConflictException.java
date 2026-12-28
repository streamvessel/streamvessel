package com.streamvessel.be.mcp.token;

import lombok.Getter;

/** A change to a token's places refused with 409; {@link McpTokenController} answers it. */
@Getter
public class McpTokenScopeConflictException extends RuntimeException {

    private final McpTokenScopeConflict conflict;

    McpTokenScopeConflictException(McpTokenScopeConflict conflict) {
        super(conflict.message);
        this.conflict = conflict;
    }
}
