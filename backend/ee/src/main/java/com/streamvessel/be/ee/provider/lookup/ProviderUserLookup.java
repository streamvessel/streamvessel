package com.streamvessel.be.ee.provider.lookup;

import java.util.Optional;
import java.util.Set;

/**
 * Reads the provider's users and groups for bridge mode: the check before each trade, the gone-user
 * report and console sign-in. Each provider implements it in its own package (RustFS:
 * {@code provider/rustfs/lookup/}). See ee/docs/design-notes/provider-lookup.md.
 *
 * Every method throws {@link ProviderLookupFailedException} when the provider's storage could not be
 * read; an empty answer always means the provider said so.
 */
public interface ProviderUserLookup {

    /**
     * The issuer of every bridge-mode {@code user_identities} row: a username is unique only within
     * one provider's storage.
     */
    String identityIssuer();

    /**
     * The user named {@code name}, or empty when the provider's storage has no such user. The storage's
     * root account is a user only when the install names it ({@code provider.bridge.root}), holding the
     * one policy the install sets.
     */
    Optional<ProviderUser> findUser(String name);

    /** The group named {@code name}, or empty when the provider's storage has no such group. */
    Optional<ProviderGroup> findGroup(String name);

    /**
     * The name of every user the provider's storage lists, enabled or not: no service account or
     * temporary key, and root only when the install names it. A name missing here is a deleted user
     * ({@link GoneUserReport}).
     */
    Set<String> userNames();
}
