package com.streamvessel.be.ee.provider.rustfs.pickup;

import com.streamvessel.be.ee.provider.pickup.ConsoleSession;
import com.streamvessel.be.ee.provider.pickup.PickupRefusedException;
import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import com.streamvessel.be.util.JsonNodes;
import java.time.Instant;
import java.util.Base64;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Refuses temporary keys that are narrower than the user they name. An AssumeRole key with an
 * inline policy of its own would otherwise sign in with the user's full rights. RustFS 1.0.6
 * reports the user's whole policy in {@code accountinfo} for such a key too, so the session token
 * is read instead: a JWT whose claims are {@code parent} (the user) and {@code exp}, plus {@code
 * sessionPolicy} when the key was narrowed. A console session never has one.
 *
 * Call this only after RustFS has accepted the session as temporary keys ({@link ConsoleAccountLookup}):
 * the token is not verified here. RustFS checks the token of temporary keys, and ignores one sent
 * with any other.
 */
@Component
@ConditionalOnBridgeMode
public class WholeConsoleSessionCheck {

    private final ObjectMapper json = new ObjectMapper();

    /**
     * @return when RustFS ends the session, its token's {@code exp}
     * @throws PickupRefusedException {@code NOT_A_CONSOLE_SESSION} when the token is not RustFS's
     *                                kind, names another user, or carries a policy of its own
     */
    public Instant requireWholeSessionOf(String accountName, ConsoleSession session) {
        JsonNode claims = claimsOf(session.sessionToken());
        JsonNode expiry = claims.path("exp");
        if (!expiry.isIntegralNumber()) {
            throw notAConsoleSession("its token names no expiry");
        }
        if (!accountName.equals(JsonNodes.text(claims.path("parent")))) {
            throw notAConsoleSession("its token names another user");
        }
        JsonNode sessionPolicy = claims.path("sessionPolicy");
        if (!sessionPolicy.isMissingNode() && !sessionPolicy.isNull()) {
            throw notAConsoleSession("its token carries a policy of its own");
        }
        return Instant.ofEpochSecond(expiry.asLong());
    }

    private JsonNode claimsOf(String token) {
        String[] parts = token.split("\\.", -1);
        if (parts.length != 3) {
            throw notAConsoleSession("its token is not RustFS's");
        }
        try {
            JsonNode claims = json.readTree(Base64.getUrlDecoder().decode(parts[1]));
            if (!claims.isObject()) {
                throw notAConsoleSession("its token is not RustFS's");
            }
            return claims;
        } catch (IllegalArgumentException | JacksonException unreadable) {
            throw notAConsoleSession("its token is not RustFS's");
        }
    }

    private static PickupRefusedException notAConsoleSession(String why) {
        return new PickupRefusedException(
                PickupRefusedException.Refusal.NOT_A_CONSOLE_SESSION,
                "The keys are not a whole console session: " + why);
    }
}
