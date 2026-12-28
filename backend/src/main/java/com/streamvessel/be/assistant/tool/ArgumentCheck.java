package com.streamvessel.be.assistant.tool;

import java.util.Iterator;
import java.util.Optional;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/**
 * Holds a tool call's arguments to the exact JSON types its schema names, before anything reads
 * them. Jackson's conversion is lenient (the text "True" becomes true, a padded or base64 UUID a
 * UUID), so without this the run's classification and the tool could read one argument two ways.
 * Null counts as absent, as the MCP server treats it.
 */
final class ArgumentCheck {

    /** The 36-character form, the only one a UUID argument may take. */
    private static final Pattern UUID_TEXT =
            Pattern.compile("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");

    private ArgumentCheck() {}

    /** Why {@code value} does not match {@code schema}, worded for the model; empty when it does. */
    static Optional<String> refusal(JsonNode schema, JsonNode value, String path) {
        if (value == null || value.isNull()) {
            return Optional.empty();
        }
        String type = schema.path("type").asString("");
        boolean matches =
                switch (type) {
                    case "string" -> value.isString();
                    case "boolean" -> value.isBoolean();
                    case "integer" -> value.isIntegralNumber();
                    case "number" -> value.isNumber();
                    case "object" -> value.isObject();
                    case "array" -> value.isArray();
                    default -> true;
                };
        if (!matches) {
            return Optional.of("Argument '" + path + "' must be a JSON " + type + ".");
        }
        if ("uuid".equals(schema.path("format").asString(""))
                && !UUID_TEXT.matcher(value.asString()).matches()) {
            return Optional.of("Argument '" + path + "' must be an id in the form list_connections gives.");
        }
        if (value.isArray()) {
            JsonNode items = schema.path("items");
            for (int i = 0; i < value.size(); i++) {
                Optional<String> refused = refusal(items, value.get(i), path + "[" + i + "]");
                if (refused.isPresent()) {
                    return refused;
                }
            }
        }
        if (value.isObject() && schema.has("properties")) {
            return objectRefusal(schema, value, path);
        }
        if (value.isObject() && schema.path("additionalProperties").isObject()) {
            for (JsonNode entry : value) {
                Optional<String> refused = refusal(schema.path("additionalProperties"), entry, path + ".*");
                if (refused.isPresent()) {
                    return refused;
                }
            }
        }
        return Optional.empty();
    }

    private static Optional<String> objectRefusal(JsonNode schema, JsonNode value, String path) {
        JsonNode properties = schema.path("properties");
        boolean closed = !schema.path("additionalProperties").asBoolean(true);
        String prefix = path.isEmpty() ? "" : path + ".";
        for (Iterator<String> names = value.propertyNames().iterator(); names.hasNext(); ) {
            String name = names.next();
            if (!properties.has(name)) {
                if (closed) {
                    return Optional.of("Unknown argument '" + prefix + name + "'.");
                }
                continue;
            }
            Optional<String> refused = refusal(properties.path(name), value.get(name), prefix + name);
            if (refused.isPresent()) {
                return refused;
            }
        }
        for (JsonNode required : schema.path("required")) {
            JsonNode present = value.get(required.asString());
            if (present == null || present.isNull()) {
                return Optional.of("Missing argument '" + prefix + required.asString() + "'.");
            }
        }
        return Optional.empty();
    }
}
