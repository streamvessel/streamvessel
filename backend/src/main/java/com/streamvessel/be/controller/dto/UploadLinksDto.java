package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** One single-PUT link per key, in request order; each lasts {@code expiresInMinutes} from signing. */
public record UploadLinksDto(List<UploadLink> links, int expiresInMinutes) {

    /** These links, with {@code confirmUpload} set on the keys in {@code confirm}. */
    public UploadLinksDto confirming(Set<String> confirm) {
        return new UploadLinksDto(
                links.stream()
                        .map(link -> confirm.contains(link.key())
                                ? new UploadLink(link.key(), link.url(), link.headers(), Boolean.TRUE)
                                : link)
                        .toList(),
                expiresInMinutes);
    }

    /**
     * @param headers what the PUT must send as signed, such as a create-only link's {@code If-None-Match}
     * @param confirmUpload set when the web app should report the PUT through {@code POST
     *     /object/uploaded}: an Upload only person's file, which the owner sees
     */
    public record UploadLink(
            String key,
            String url,
            @JsonInclude(JsonInclude.Include.NON_NULL) Map<String, String> headers,
            @JsonInclude(JsonInclude.Include.NON_NULL) Boolean confirmUpload) {

        public UploadLink(String key, String url, Map<String, String> headers) {
            this(key, url, headers, null);
        }
    }
}
