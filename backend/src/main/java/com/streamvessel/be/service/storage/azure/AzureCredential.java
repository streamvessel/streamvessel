package com.streamvessel.be.service.storage.azure;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * What an Azure connection signs its requests with. Which of the two a stored secret is shows in the
 * secret itself: a SAS token has a signature parameter ({@code sig}), an account key is plain base64.
 */
public sealed interface AzureCredential {

    /** Longer than any token Azure makes, and short enough for its column once encrypted. */
    int MAX_LENGTH = 2048;

    /** The storage account's key: signs every request, and links to single blobs. */
    record AccountKey(String base64) implements AzureCredential {

        byte[] bytes() {
            return Base64.getDecoder().decode(base64);
        }

        @Override
        public String toString() {
            return "AccountKey[REDACTED]";
        }
    }

    /**
     * Goes on every request's query. It can sign nothing narrower than itself, so no link handed out
     * ever carries it.
     */
    record SasToken(Map<String, String> parameters) implements AzureCredential {

        /** When Azure stops accepting it, if it says so: one tied to a stored access policy may not. */
        Optional<Instant> expiresAt() {
            String expiry = parameters.get("se");
            if (expiry == null) {
                return Optional.empty();
            }
            try {
                return Optional.of(Instant.parse(expiry.length() == 10 ? expiry + "T00:00:00Z" : expiry));
            } catch (DateTimeParseException shorterForm) {
                return Optional.empty();
            }
        }

        @Override
        public String toString() {
            return "SasToken[REDACTED]";
        }
    }

    /**
     * The secret as it is stored: trimmed, and a SAS URL or a leading {@code ?} cut down to the token.
     *
     * @throws IllegalArgumentException when it is neither a SAS token nor an account key; the message
     *     is for the user and never repeats the secret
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
            // The decoder's message would quote the secret's characters.
            throw new IllegalArgumentException("That is neither a SAS token nor an account key");
        }
    }
}
