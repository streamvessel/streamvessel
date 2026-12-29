package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.Map;

/**
 * A presigned S3 URL: the browser sends the {@code GET} or {@code PUT} straight to the storage.
 *
 * @param expirationMinutes present only when the link lasts less than was asked: a share's cap,
 *     or a role session that ends sooner
 * @param headers what an upload link's PUT must send as signed, such as a create-only link's
 *     {@code If-None-Match}
 * @param confirmUpload set on an upload link when the web app should report the PUT through
 *     {@code POST /object/uploaded}
 */
public record PresignedLinkDto(
        String presignedLink,
        @JsonInclude(JsonInclude.Include.NON_NULL) Integer expirationMinutes,
        @JsonInclude(JsonInclude.Include.NON_NULL) Map<String, String> headers,
        @JsonInclude(JsonInclude.Include.NON_NULL) Boolean confirmUpload) {

    public PresignedLinkDto(String presignedLink, Integer expirationMinutes, Map<String, String> headers) {
        this(presignedLink, expirationMinutes, headers, null);
    }

    public PresignedLinkDto(String presignedLink) {
        this(presignedLink, null, null, null);
    }

    public PresignedLinkDto(String presignedLink, Integer expirationMinutes) {
        this(presignedLink, expirationMinutes, null, null);
    }

    /** A link that lasts {@code effective} minutes, naming them only when that is shorter than {@code asked}. */
    public static PresignedLinkDto lasting(String presignedLink, int effective, int asked) {
        return new PresignedLinkDto(presignedLink, shortened(effective, asked));
    }

    /** {@link #expirationMinutes()}: the link's lifetime only when it is shorter than asked. */
    public static Integer shortened(int effective, int asked) {
        return effective < asked ? effective : null;
    }
}
