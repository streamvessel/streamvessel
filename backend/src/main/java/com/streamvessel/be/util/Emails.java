package com.streamvessel.be.util;

import java.util.Locale;
import java.util.Optional;

/**
 * The canonical form of an email address for identity comparisons.
 *
 * <p>One definition, because two would eventually decide different things about the same person: a
 * connection share is stored against this form and matched against it when the recipient signs in,
 * so a drift between the login path and the sharing path would activate a pending invite for an
 * account the owner never named — or leave it inert forever.
 */
public final class Emails {

    private Emails() {}

    /**
     * Trim and lower-case, nothing else. {@code Locale.ROOT} because a Turkish-locale JVM maps
     * {@code I} to {@code ı}, which would silently change who a stored address matches. No Gmail
     * dot or {@code +tag} folding either — that would let one user claim another's account.
     */
    public static String normalize(String email) {
        return email == null ? "" : email.trim().toLowerCase(Locale.ROOT);
    }

    /**
     * The normalised address, or empty for none. Use it to match a user against shares:
     * {@link #normalize} turns a missing email into {@code ""}, which would match every account
     * with no email.
     */
    public static Optional<String> normalized(String email) {
        String address = normalize(email);
        return address.isEmpty() ? Optional.empty() : Optional.of(address);
    }
}
