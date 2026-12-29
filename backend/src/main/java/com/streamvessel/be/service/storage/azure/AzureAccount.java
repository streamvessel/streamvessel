package com.streamvessel.be.service.storage.azure;

import com.streamvessel.be.security.outbound.PublicAddresses;
import com.streamvessel.be.service.storage.Endpoints;
import java.net.InetAddress;
import java.net.URI;
import java.time.Instant;
import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Pattern;
import software.amazon.awssdk.utils.http.SdkHttpUtils;

/** @param endpoint without a trailing slash; Azurite's carries the account in its path */
public record AzureAccount(String name, URI endpoint, AzureCredential credential) {

    private static final Pattern ACCOUNT_NAME = Pattern.compile("[a-z0-9]{3,24}");

    public static AzureAccount of(String name, String serviceEndpoint, String secret) {
        return new AzureAccount(name, URI.create(endpointOf(name, serviceEndpoint)), AzureCredential.parse(secret));
    }

    public static boolean isAccountName(String name) {
        return name != null && ACCOUNT_NAME.matcher(name).matches();
    }

    /** The endpoint to store: the one given, or the public cloud's. A refusal's message is for the user. */
    public static String endpointOf(String accountName, String serviceEndpoint) {
        if (serviceEndpoint == null || serviceEndpoint.isBlank()) {
            return "https://" + accountName + ".blob.core.windows.net";
        }
        URI uri;
        try {
            uri = Endpoints.toUri(serviceEndpoint.strip().replaceAll("/+$", ""));
        } catch (IllegalArgumentException malformed) {
            throw new IllegalArgumentException("The service endpoint is not a valid URL");
        }
        if (uri.getHost() == null || uri.getRawUserInfo() != null) {
            throw new IllegalArgumentException("The service endpoint must name a host");
        }
        if (uri.getRawQuery() != null || uri.getRawFragment() != null) {
            throw new IllegalArgumentException(
                    "The service endpoint is the Blob service address alone; the SAS token has its own field");
        }
        // A SAS token travels in every query string, so plain http is for a local emulator only.
        if (!"https".equalsIgnoreCase(uri.getScheme()) && !isLocal(uri.getHost())) {
            throw new IllegalArgumentException("The service endpoint must be an https URL");
        }
        return uri.toString();
    }

    private static boolean isLocal(String host) {
        if ("localhost".equals(host.toLowerCase(Locale.ROOT))) {
            return true;
        }
        try {
            // A literal only: a name is never resolved here, and what it resolves to can change.
            return !PublicAddresses.isPublic(InetAddress.ofLiteral(host));
        } catch (IllegalArgumentException aName) {
            return false;
        }
    }

    /** Both null is the account. Refuses a {@code .} or {@code ..} segment, which a URL would drop. */
    String pathOf(String container, String blob) {
        if (hasDotSegment(container) || hasDotSegment(blob)) {
            throw AzureErrors.notAddressable(blob == null ? container : blob);
        }
        StringBuilder path = new StringBuilder(endpoint.getRawPath()).append('/');
        if (container != null) {
            path.append(SdkHttpUtils.urlEncode(container));
            if (blob != null) {
                path.append('/').append(encodeBlob(blob));
            }
        }
        return path.toString();
    }

    /** When its SAS token stops working; empty for an account key, or a token that names no expiry. */
    public Optional<Instant> tokenExpiry() {
        return credential instanceof AzureCredential.SasToken sas ? sas.expiresAt() : Optional.empty();
    }

    /** A backslash counts as a slash: some proxies read it as one. */
    public static boolean hasDotSegment(String name) {
        return name != null
                && Arrays.stream(name.split("[/\\\\]", -1))
                        .anyMatch(segment -> ".".equals(segment) || "..".equals(segment));
    }

    /** Azure reads {@code %2F} as a slash, and the HTTP client rewrites a {@code //} it is given, after
     *  the signature was made. So a slash that follows another, or leads the name, is encoded here. */
    private static String encodeBlob(String blob) {
        String encoded = SdkHttpUtils.urlEncodeIgnoreSlashes(blob);
        StringBuilder path = new StringBuilder(encoded.length());
        for (int i = 0; i < encoded.length(); i++) {
            char c = encoded.charAt(i);
            boolean repeated = c == '/' && (i == 0 || encoded.charAt(i - 1) == '/');
            path.append(repeated ? "%2F" : String.valueOf(c));
        }
        return path.toString();
    }

    String urlOf(String container, String blob) {
        return endpoint.getScheme() + "://" + endpoint.getRawAuthority() + pathOf(container, blob);
    }
}
