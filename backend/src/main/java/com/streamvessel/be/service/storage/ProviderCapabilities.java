package com.streamvessel.be.service.storage;

import java.util.Map;

/**
 * What a storage provider honours on a PUT, keyed on the provider a connection points at. The one
 * place that decision is made; a caller never guesses per request. Each is off unless the provider
 * is known to honour it: a header a provider ignores would read as protection that is not there.
 * See docs/design-notes/secrets-and-storage.md § Conditional writes by provider.
 *
 * @param honoursIfNoneMatch whether a signed {@code If-None-Match: *} refuses to replace an existing
 *     object, which makes a presigned PUT create-only
 * @param honoursIfMatch whether {@code If-Match} on a PUT refuses to replace any revision but the one
 *     it names, which makes a write back of a file that was read safe against a change in between
 * @param givesNullVersionsAnId whether a file with the id {@code "null"} gets another once something
 *     replaces it, so that {@code "null"} cannot be restored afterwards
 */
public record ProviderCapabilities(boolean honoursIfNoneMatch, boolean honoursIfMatch, boolean givesNullVersionsAnId) {

    public ProviderCapabilities(boolean honoursIfNoneMatch, boolean honoursIfMatch) {
        this(honoursIfNoneMatch, honoursIfMatch, false);
    }

    /** Only the providers whose capabilities differ; see docs/design-notes/secrets-and-storage.md. */
    public enum Provider {
        AWS,
        S3_COMPATIBLE,
        AZURE;

        /** An S3 connection's. @param aws as {@code S3ClientProvider#isAwsConnection} decides it — never re-derived here */
        public static Provider of(boolean aws) {
            return aws ? AWS : S3_COMPATIBLE;
        }
    }

    private static final Map<Provider, ProviderCapabilities> BY_PROVIDER = Map.of(
            Provider.AWS, new ProviderCapabilities(true, true),
            Provider.S3_COMPATIBLE, new ProviderCapabilities(false, false),
            Provider.AZURE, new ProviderCapabilities(true, true, true));

    public static ProviderCapabilities of(Provider provider) {
        return BY_PROVIDER.get(provider);
    }
}
