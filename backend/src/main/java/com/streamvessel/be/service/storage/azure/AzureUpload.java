package com.streamvessel.be.service.storage.azure;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.util.Base64Url;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/**
 * A block upload's id, which is its whole record: Azure opens no upload, and takes the blob's headers
 * and metadata only at the commit. The nonce names this upload's blocks.
 */
record AzureUpload(String nonce, ObjectAttributes attributes) {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int NONCE_BYTES = 8;
    private static final Pattern NONCE = Pattern.compile("[0-9a-f]{" + 2 * NONCE_BYTES + "}");
    private static final Pattern BLOCK = Pattern.compile("(" + NONCE + ")-(\\d{6})");

    /** The id as it travels: only what is set, under short names, since it goes out with every part. */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private record Wire(
            String n,
            String type,
            String enc,
            String lang,
            String cache,
            String disp,
            Map<String, String> meta,
            String tier) {}

    static AzureUpload open(ObjectAttributes attributes) {
        byte[] nonce = new byte[NONCE_BYTES];
        RANDOM.nextBytes(nonce);
        return new AzureUpload(HexFormat.of().formatHex(nonce), attributes);
    }

    String id() {
        ObjectAttributes a = attributes;
        Wire wire = new Wire(
                nonce,
                a.contentType(),
                a.contentEncoding(),
                a.contentLanguage(),
                a.cacheControl(),
                a.contentDisposition(),
                a.userMetadata(),
                a.storageClass());
        return Base64Url.encode(JSON.writeValueAsBytes(wire));
    }

    static AzureUpload parse(String uploadId) {
        try {
            Wire wire = JSON.readValue(Base64Url.decode(uploadId), Wire.class);
            if (wire != null && wire.n() != null && NONCE.matcher(wire.n()).matches()) {
                return new AzureUpload(
                        wire.n(),
                        new ObjectAttributes(
                                wire.type(),
                                wire.enc(),
                                wire.lang(),
                                wire.cache(),
                                wire.disp(),
                                wire.meta(),
                                wire.tier()));
            }
        } catch (JacksonException | IllegalArgumentException notOurs) {
            // Refused below, as S3 refuses an id it never gave.
        }
        throw noSuchUpload();
    }

    static StorageException noSuchUpload() {
        return StorageException.service("NoSuchUpload", 404, "The upload is not open", null);
    }

    /** Every block id of one blob must have the same length, so the number is padded. */
    String blockId(int partNumber) {
        String id = "%s-%06d".formatted(nonce, partNumber);
        return Base64.getEncoder().encodeToString(id.getBytes(StandardCharsets.UTF_8));
    }

    /** The part a block of this upload holds, or 0 for another upload's block. */
    int partNumberOf(String blockId) {
        try {
            Matcher block = BLOCK.matcher(new String(Base64.getDecoder().decode(blockId), StandardCharsets.UTF_8));
            return block.matches() && block.group(1).equals(nonce) ? Integer.parseInt(block.group(2)) : 0;
        } catch (IllegalArgumentException anotherTools) {
            return 0;
        }
    }
}
