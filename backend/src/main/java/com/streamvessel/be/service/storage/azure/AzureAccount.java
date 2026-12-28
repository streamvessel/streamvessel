package com.streamvessel.be.service.storage.azure;

import com.streamvessel.be.security.outbound.PublicAddresses;
import com.streamvessel.be.service.storage.Endpoints;
import com.streamvessel.be.service.storage.StorageException;
import java.net.InetAddress;
import java.net.URI;
import java.util.Arrays;
import java.util.Locale;
import java.util.regex.Pattern;
import software.amazon.awssdk.utils.http.SdkHttpUtils;

/**
 * One storage account: its name, its Blob service address and what signs for it.
 *
 * @param endpoint the address without a trailing slash; Azurite's carries the account in its path
 */
public record AzureAccount(String name, URI endpoint, AzureCredential credential) {

    private static final Pattern ACCOUNT_NAME = Pattern.compile("[a-z0-9]{3,24}");

    public static AzureAccount of(String name, String serviceEndpoint, String secret) {
        return new AzureAccount(name, URI.create(endpointOf(name, serviceEndpoint)), AzureCredential.parse(secret));
    }

    public static boolean isAccountName(String name) {
        return name != null && ACCOUNT_NAME.matcher(name).matches();
    }

    /**
     * The Blob service address to store: the one given, or the public cloud's for the account.
     *
     * @throws IllegalArgumentException with a message for the user when it is no such address
     */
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

    /**
     * The encoded path of a container, a blob in it, or the account itself when both are null.
     *
     * @throws StorageException when a segment is {@code .} or {@code ..}: an address drops such a segment
     *     and would reach another blob, perhaps outside the folder the caller may use
     */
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

    /** A backslash counts as a slash, since some of what stands before a storage reads it as one. */
    private static boolean hasDotSegment(String name) {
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

    /** The address of a blob, with nothing that authorizes a request to it. */
    String urlOf(String container, String blob) {
        return endpoint.getScheme() + "://" + endpoint.getRawAuthority() + pathOf(container, blob);
    }
}
