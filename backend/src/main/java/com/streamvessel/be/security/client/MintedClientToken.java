package com.streamvessel.be.security.client;

/** The stored row plus the plaintext, which exists only for the length of the minting response. */
public record MintedClientToken(ClientAccessToken token, String plaintext) {

    // The generated toString() would print a working credential.
    @Override
    public String toString() {
        return "MintedClientToken[tokenId=" + token.getId() + "]";
    }
}
