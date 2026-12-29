package com.streamvessel.be.service.storage.azure;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/** A stored secret with a {@code sig} parameter is a SAS token; otherwise it is an account key. */
public sealed interface AzureCredential {

    /** Longer than any token Azure makes, and short enough for its column once encrypted. */
    int MAX_LENGTH = 2048;

    record AccountKey(String base64) implements AzureCredential {

        byte[] bytes() {
            return Base64.getDecoder().decode(base64);
        }

        @Override
        public String toString() {
            return "AccountKey[REDACTED]";
        }
    }

    record SasToken(Map<String, String> parameters) implements AzureCredential {

        /** Empty where the token names no expiry: a stored access policy may hold it. */
        Optional<Instant> expiresAt() {
            String expiry = parameters.get("se");
            if (expiry == null) {
                return Optional.empty();
            }
            try {
                return Optional.of(OffsetDateTime.parse(expiry.length() == 10 ? expiry + "T00:00Z" : expiry)
                        .toInstant());
            } catch (DateTimeParseException unreadable) {
                return Optional.empty();
            }
        }

        @Override
        public String toString() {
            return "SasToken[REDACTED]";
        }
    }

    /**
     * Trims the secret and cuts a SAS URL or a leading {@code ?} down to the token.
     *
     * @throws IllegalArgumentException with a message for the user, which never repeats the secret
     */
    static String normalise(String secret) {
        String trimmed = secret == null ? "" : secret.strip();
        if (trimmed.isEmpty()) {
            throw new IllegalArgumentException("Enter a SAS token or an account key");
        }
        if (trimmed.length() > MAX_LENGTH) {
            throw new IllegalArgumentException("That is too long for a SAS token or an account key");
        }
        if (trimmed.contains("?") || trimmed.contains("://") || hasSignature(trimmed)) {
            String token = trimmed.substring(trimmed.indexOf('?') + 1);
            if (parametersOf(token).getOrDefault("sig", "").isBlank()) {
                throw new IllegalArgumentException("That SAS token has no signature (sig=); copy the whole token");
            }
            return token;
        }
        try {
            if (Base64.getDecoder().decode(trimmed).length > 0) {
                return trimmed;
            }
        } catch (IllegalArgumentException notBase64) {
            // Refused below: the decoder's message would quote the key's characters.
        }
        throw new IllegalArgumentException("That is neither a SAS token nor an account key");
    }

    static AzureCredential parse(String secret) {
        String normalised = normalise(secret);
        return hasSignature(normalised)
                ? new SasToken(Map.copyOf(parametersOf(normalised)))
                : new AccountKey(normalised);
    }

    /** By the parameter's name: a key's base64 may itself end in {@code sig==}. */
    private static boolean hasSignature(String secret) {
        return parametersOf(secret).containsKey("sig");
    }

    private static Map<String, String> parametersOf(String token) {
        Map<String, String> parameters = new LinkedHashMap<>();
        for (String pair : token.split("&")) {
            int equals = pair.indexOf('=');
            if (equals > 0) {
                parameters.put(decode(pair.substring(0, equals)), decode(pair.substring(equals + 1)));
            }
        }
        return parameters;
    }

    /** A bare '+' is one: a base64 signature pasted unencoded must not turn into spaces. */
    private static String decode(String value) {
        try {
            return URLDecoder.decode(value.replace("+", "%2B"), StandardCharsets.UTF_8);
        } catch (IllegalArgumentException badEscape) {
            throw new IllegalArgumentException("That is neither a SAS token nor an account key");
        }
    }
}
