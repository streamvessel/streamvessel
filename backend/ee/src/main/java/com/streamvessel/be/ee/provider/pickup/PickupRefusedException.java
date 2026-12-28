package com.streamvessel.be.ee.provider.pickup;

import com.streamvessel.be.ee.provider.lookup.FederatedAccessRevokedException;
import com.streamvessel.be.security.SafeRedirect;
import lombok.Getter;

/**
 * A console session pickup that signs nobody in. Its message never holds the posted session.
 * {@link Refusal#errorCode()} is what the web app is told.
 */
@Getter
public class PickupRefusedException extends RuntimeException {

    public enum Refusal {
        /** The started sign-in is missing, used already, expired or from another browser session. */
        SIGN_IN_EXPIRED("SignInExpired"),
        /** The request did not come from the console's pickup page. */
        WRONG_ORIGIN("WrongOrigin"),
        /** The request is not a small form POST with every field. */
        BAD_REQUEST("BadPickupRequest"),
        /** Too many pickups from one address. */
        TOO_MANY_ATTEMPTS("TooManyAttempts"),
        /** The provider's storage refused the console session: it ended, or it was never valid. */
        CONSOLE_SESSION_REFUSED("ConsoleSessionRefused"),
        /**
         * The session is not a provider user's: the root user (unless the install names it), a service account, Stream Vessel's own
         * lookup, or another sign-in.
         */
        NOT_A_CONSOLE_USER("NotAConsoleUser"),
        /**
         * The keys are not a whole console session: no session token, or a policy narrower or other
         * than the user's own, as a service account's or an AssumeRole key with its own policy has.
         */
        NOT_A_CONSOLE_SESSION("NotAConsoleSession"),
        /** The provider's storage says the user may not have keys: gone, disabled, or holding no policy. */
        ACCESS_REVOKED(FederatedAccessRevokedException.ERROR_CODE),
        /** The provider's storage could not be read. */
        PROVIDER_UNAVAILABLE("ProviderUnavailable");

        private final String errorCode;

        Refusal(String errorCode) {
            this.errorCode = errorCode;
        }

        public String errorCode() {
            return errorCode;
        }
    }

    private final Refusal refusal;

    public PickupRefusedException(Refusal refusal, String message) {
        super(message);
        this.refusal = refusal;
    }

    public PickupRefusedException(Refusal refusal, String message, Throwable cause) {
        super(message, cause);
        this.refusal = refusal;
    }

    /** A refusal naming the provider user and why; never a posted value. */
    public static PickupRefusedException forUser(Refusal refusal, String username, String why, Throwable cause) {
        return new PickupRefusedException(
                refusal,
                "Console sign-in refused for provider user '" + SafeRedirect.forLog(username) + "': " + why,
                cause);
    }
}
