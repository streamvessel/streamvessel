package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import tools.jackson.core.exc.StreamConstraintsException;
import tools.jackson.core.json.JsonFactory;
import tools.jackson.core.json.JsonFactoryBuilder;
import tools.jackson.databind.json.JsonMapper;

/**
 * Several endpoints bind unbounded collections, and Jackson materialises every element before any
 * of their own limits run — so this cap is the only thing standing between an authenticated caller
 * and the heap. It is one bean far from the endpoints it protects, which is exactly the kind of
 * thing that silently stops applying.
 */
class JsonRequestSizeConfigurationTest {

    private JsonMapper mapperWithTheCap() {
        JsonFactoryBuilder builder = JsonFactory.builder();
        new JsonRequestSizeConfiguration().jsonDocumentLengthCustomizer().customize(builder);
        return JsonMapper.builder(builder.build()).build();
    }

    @Test
    void aDocumentBeyondTheCapIsRefused() {
        String oversized = "[\"" + "x".repeat((int) JsonRequestSizeConfiguration.MAX_JSON_DOCUMENT_BYTES) + "\"]";

        assertThatThrownBy(() -> mapperWithTheCap().readTree(oversized)).isInstanceOf(StreamConstraintsException.class);
    }

    /** The manifest the cap has to leave room for: 10,000 parts is S3's own ceiling. */
    @Test
    void aFullTenThousandPartManifestStillParses() {
        StringBuilder manifest = new StringBuilder("{\"parts\":[");
        for (int i = 1; i <= 10_000; i++) {
            manifest.append(i > 1 ? "," : "")
                    .append("{\"partNumber\":")
                    .append(i)
                    .append(",\"eTag\":\"\\\"d41d8cd98f00b204e9800998ecf8427e\\\"\"}");
        }
        manifest.append("]}");

        assertThat(manifest.length()).isLessThan((int) JsonRequestSizeConfiguration.MAX_JSON_DOCUMENT_BYTES);
        assertThat(mapperWithTheCap().readTree(manifest.toString()).get("parts").size())
                .isEqualTo(10_000);
    }
}
