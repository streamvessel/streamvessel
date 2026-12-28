package com.streamvessel.be.ee.provider.lookup;

import java.util.List;

/**
 * A provider group as the lookup reads it.
 *
 * @param name     the group's name
 * @param enabled  whether the provider applies the group's policies to its members
 * @param policies the policies attached to the group
 */
public record ProviderGroup(String name, boolean enabled, List<String> policies) {}
