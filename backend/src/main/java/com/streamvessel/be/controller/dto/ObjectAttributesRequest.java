package com.streamvessel.be.controller.dto;

import com.streamvessel.be.service.storage.ObjectAttributes;
import java.util.Map;
import lombok.Data;

/** Attributes a write stores on the object it creates. */
@Data
public class ObjectAttributesRequest {
    private String contentType;
    private String contentEncoding;
    private String contentLanguage;
    private String cacheControl;
    private String contentDisposition;
    private Map<String, String> userMetadata;

    public ObjectAttributes toAttributes() {
        return new ObjectAttributes(
                contentType, contentEncoding, contentLanguage, cacheControl, contentDisposition, userMetadata);
    }
}
