package com.streamvessel.be.service.storage;

import java.util.List;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

/** SDK-agnostic CORS rule. Methods are plain HTTP verbs ("GET", "PUT", ...). */
@Data
@NoArgsConstructor
@AllArgsConstructor
public class CorsRule {
    private String id;
    private List<String> allowedMethods;
    private List<String> allowedHeaders;
    private List<String> exposedHeaders;
    private List<String> allowedOrigins;
    /** How long a browser may keep the answer to a preflight. Null leaves it to the storage. */
    private Integer maxAgeSeconds;

    public CorsRule(
            String id,
            List<String> allowedMethods,
            List<String> allowedHeaders,
            List<String> exposedHeaders,
            List<String> allowedOrigins) {
        this(id, allowedMethods, allowedHeaders, exposedHeaders, allowedOrigins, null);
    }
}
