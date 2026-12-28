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
}
