package com.streamvessel.be.config;

import org.springframework.boot.jackson.autoconfigure.JsonFactoryBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import tools.jackson.core.StreamReadConstraints;

/**
 * Caps the size of any JSON request body the app will parse.
 *
 * <p>Several endpoints bind unbounded collections — the multipart completion manifest and its part
 * numbers, and the object-metadata key/value lists — and Jackson materialises every element before
 * any of their own limits can run, so an authenticated caller could otherwise pressure the heap of
 * a 512MB instance with one request. Enforced by the parser as bytes are consumed, which is why it
 * is here and not a {@code Content-Length} check: a chunked request carries no length to check.
 *
 * Applies to JSON only. The editor's save, which takes a file, has its own cap and never reaches
 * Jackson.
 */
@Configuration
public class JsonRequestSizeConfiguration {

    /** ~3x the largest legitimate body: a 10,000-part manifest is roughly 600KB. */
    static final long MAX_JSON_DOCUMENT_BYTES = 2L * 1024 * 1024;

    @Bean
    JsonFactoryBuilderCustomizer jsonDocumentLengthCustomizer() {
        return builder -> builder.streamReadConstraints(StreamReadConstraints.defaults()
                .rebuild()
                .maxDocumentLength(MAX_JSON_DOCUMENT_BYTES)
                .build());
    }
}
