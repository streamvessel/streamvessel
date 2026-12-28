package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;
import java.util.Map;

/** One single-PUT link per key, in request order; each lasts {@code expiresInMinutes} from signing. */
public record UploadLinksDto(List<UploadLink> links, int expiresInMinutes) {

    /** @param headers what the PUT must send as signed, such as a create-only link's {@code If-None-Match} */
    public record UploadLink(
            String key,
            String url,
            @JsonInclude(JsonInclude.Include.NON_NULL) Map<String, String> headers) {}
}
