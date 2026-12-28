package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.streamvessel.be.service.storage.MultipartPart;
import java.util.List;
import lombok.Data;

/** The completion manifest: every uploaded part with the ETag S3 returned for it. */
@Data
public class CompleteMultipartUploadRequest {

    private List<Part> parts;

    /**
     * A null part number — absent, or a null element from a manifest like {@code {"parts":[null]}} —
     * becomes 0, which the service rejects as out of range. Mapping it rather than dereferencing it
     * is what keeps a malformed manifest a 400 instead of an NPE.
     */
    public List<MultipartPart> toParts() {
        if (parts == null) {
            return List.of();
        }
        return parts.stream()
                .map(part -> part == null
                        ? new MultipartPart(0, null)
                        : new MultipartPart(part.partNumber() == null ? 0 : part.partNumber(), part.eTag()))
                .toList();
    }

    /**
     * One uploaded part. {@code eTag} is pinned rather than derived: Jackson 2 and 3 derive
     * different names from a {@code getETag()} accessor, and this name is the contract the front
     * end sends.
     */
    public record Part(
            Integer partNumber, @JsonProperty("eTag") String eTag) {}
}
