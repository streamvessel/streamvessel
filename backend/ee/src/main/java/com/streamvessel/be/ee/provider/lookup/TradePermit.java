package com.streamvessel.be.ee.provider.lookup;

import java.util.List;

/**
 * What one trade may ask for: whose keys, and which policies to name in the token.
 *
 * @param username the user's provider username, the token's subject
 * @param policies the user's policies as the provider's storage names them, attached directly or through an enabled
 *                 group, sorted; hand them to the signer as they are
 */
public record TradePermit(String username, List<String> policies) {}
