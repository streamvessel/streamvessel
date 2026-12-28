package com.streamvessel.be.service.storage.azure;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Base64;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Collectors;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** The two things an account key signs: a request (SharedKey) and a link to one blob (a service SAS). */
final class AzureSignatures {

    static final String VERSION = "2021-12-02";

    private static final List<String> SIGNED_HEADERS = List.of(
            "content-encoding",
            "content-language",
            "content-length",
            "content-md5",
            "content-type",
            "date",
            "if-modified-since",
            "if-match",
            "if-none-match",
            "if-unmodified-since",
            "range");

    /**
     * Azure sorts header names as .NET does text: hyphens count last, and an underscore, which a metadata
     * name may hold, comes before a digit.
     */
    private static final Comparator<String> AS_AZURE_SORTS = Comparator.comparing(
                    (String name) -> name.replace("-", "").replace('_', ' '))
            .thenComparing(Comparator.naturalOrder());

    private AzureSignatures() {}

    /**
     * The {@code Authorization} header of one request.
     *
     * @param headers lowercase names; a {@code content-length} of 0 is signed as absent, as Azure does
     * @param path the encoded path exactly as sent
     * @param query names and values before encoding
     */
    static String sharedKey(
            String account,
            AzureCredential.AccountKey key,
            String method,
            Map<String, String> headers,
            String path,
            Map<String, String> query) {
        String standard = SIGNED_HEADERS.stream()
                .map(name -> "content-length".equals(name) && "0".equals(headers.get(name))
                        ? ""
                        : headers.getOrDefault(name, ""))
                .collect(Collectors.joining("\n"));
        StringBuilder toSign =
                new StringBuilder(method).append('\n').append(standard).append('\n');
        headers.entrySet().stream()
                .filter(header -> header.getKey().startsWith("x-ms-"))
                .sorted(Map.Entry.comparingByKey(AS_AZURE_SORTS))
                .forEach(header -> toSign.append(header.getKey())
                        .append(':')
                        .append(header.getValue().strip())
                        .append('\n'));
        toSign.append('/').append(account).append(path);
        TreeMap<String, String> parameters = new TreeMap<>();
        query.forEach((name, value) -> parameters.put(name.toLowerCase(Locale.ROOT), value));
        parameters.forEach(
                (name, value) -> toSign.append('\n').append(name).append(':').append(value));
        return "SharedKey " + account + ":" + hmac(key, toSign.toString());
    }

    /**
     * The query that lets anyone who has it do {@code permissions} to one blob until {@code expiresAt}.
     * {@code contentDisposition} and {@code contentType}, when set, replace those response headers.
     */
    static Map<String, String> blobSas(
            AzureAccount account,
            AzureCredential.AccountKey key,
            String container,
            String blob,
            String permissions,
            Instant expiresAt,
            String contentDisposition,
            String contentType) {
        String expiry = expiresAt.truncatedTo(ChronoUnit.SECONDS).toString();
        String protocol = "https".equalsIgnoreCase(account.endpoint().getScheme()) ? "https" : "https,http";
        String disposition = contentDisposition == null ? "" : contentDisposition;
        String type = contentType == null ? "" : contentType;
        String toSign = String.join(
                "\n",
                permissions,
                "", // start
                expiry,
                "/blob/" + account.name() + "/" + container + "/" + blob,
                "", // stored access policy
                "", // IP range
                protocol,
                VERSION,
                "b",
                "", // snapshot
                "", // encryption scope
                "", // cache control
                disposition,
                "", // content encoding
                "", // content language
                type);
        Map<String, String> query = new LinkedHashMap<>();
        query.put("sv", VERSION);
        query.put("spr", protocol);
        query.put("se", expiry);
        query.put("sr", "b");
        query.put("sp", permissions);
        if (!disposition.isEmpty()) {
            query.put("rscd", disposition);
        }
        if (!type.isEmpty()) {
            query.put("rsct", type);
        }
        query.put("sig", hmac(key, toSign));
        return query;
    }

    private static String hmac(AzureCredential.AccountKey key, String toSign) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.bytes(), "HmacSHA256"));
            return Base64.getEncoder().encodeToString(mac.doFinal(toSign.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Unable to sign for Azure", e);
        }
    }
}
