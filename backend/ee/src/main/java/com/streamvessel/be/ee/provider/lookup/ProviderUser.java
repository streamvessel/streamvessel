package com.streamvessel.be.ee.provider.lookup;

import java.util.List;

/**
 * A provider user as the lookup reads it.
 *
 * @param name     the user's provider username
 * @param enabled  whether the provider lets the user sign in
 * @param policies the policies attached to the user directly
 * @param groups   the groups the user belongs to
 */
public record ProviderUser(String name, boolean enabled, List<String> policies, List<String> groups) {}
