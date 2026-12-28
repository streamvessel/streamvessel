package com.streamvessel.be.config;

import io.swagger.v3.oas.models.media.Content;
import io.swagger.v3.oas.models.media.DateTimeSchema;
import io.swagger.v3.oas.models.media.IntegerSchema;
import io.swagger.v3.oas.models.media.MediaType;
import io.swagger.v3.oas.models.media.ObjectSchema;
import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.media.StringSchema;
import java.nio.file.Path;
import java.util.Collection;
import java.util.Map;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** What the group customizers and the specs' content tests share; see docs/testing.md. */
public final class OpenApiSupport {

    /** Boot's error page, registered under this name by every group whose calls answer it. */
    public static final String DEFAULT_ERROR = "DefaultErrorResponse";

    private OpenApiSupport() {}

    public static Schema<?> defaultErrorResponse() {
        return new ObjectSchema()
                .description("Boot's error page: the status, its reason phrase and the path, with no message")
                .addProperty("timestamp", new DateTimeSchema())
                .addProperty("status", new IntegerSchema())
                .addProperty("error", new StringSchema().description("The status's reason phrase"))
                .addProperty("path", new StringSchema());
    }

    @SuppressWarnings("rawtypes") // swagger-core's oneOf and anyOf take a List<Schema>
    public static Schema ref(String schema) {
        return new Schema<>().$ref("#/components/schemas/" + schema);
    }

    public static Content json(Schema<?> schema) {
        return new Content().addMediaType("application/json", new MediaType().schema(schema));
    }

    public static Content jsonOf(String schema) {
        return json(ref(schema));
    }

    /** Adds "null" to each named field's type; a field that is gone fails the build. */
    public static void markNullable(Map<String, Schema> schemas, Map<String, ? extends Collection<String>> nullable) {
        nullable.forEach((name, fields) -> fields.forEach(field -> {
            Schema<?> owner = schemas.get(name);
            Schema<?> property =
                    owner == null ? null : (Schema<?>) owner.getProperties().get(field);
            if (property == null) {
                throw new IllegalStateException(name + "." + field + " is gone; update its nullable list");
            }
            property.addType("null");
        }));
    }

    static Path specFile(String group) {
        return Path.of("docs/openapi/" + group + ".json");
    }

    /** The committed spec, which {@link OpenApiSpecTest} keeps equal to the generated one. */
    public static JsonNode committedSpec(String group) {
        return new JsonMapper().readTree(specFile(group));
    }
}
