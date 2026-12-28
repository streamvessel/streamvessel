package com.streamvessel.be.mcp.token;

/** Why a change to a token's places was refused with 409. The names are the API's {@code errorCode}s. */
public enum McpTokenScopeConflict {
    TokenUnscoped("This key reaches your whole account. Make a new key to limit it to some places."),
    TokenScopeDuplicate("This key already has that place."),
    LastTokenScope("This is the key's only place. Revoke the key instead.");

    final String message;

    McpTokenScopeConflict(String message) {
        this.message = message;
    }
}
