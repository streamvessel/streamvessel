package com.streamvessel.be.mcp.token;

/** A freshly minted token. The plaintext exists only here — only its hash is persisted. */
public record MintedToken(McpAccessToken token, String plaintext) {

    // The generated toString() would print a working credential.
    @Override
    public String toString() {
        return "MintedToken[tokenId=" + token.getId() + "]";
    }
}
