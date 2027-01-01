package com.streamvessel.be.assistant.run;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import tools.jackson.databind.JsonNode;

/**
 * What a file tool call's arguments name, read one way for the classification, the checks before a
 * card, and the card. An empty string counts as absent, except {@code destinationPrefix}, where it
 * is the bucket root.
 */
record ChangeArguments(
        UUID connectionId,
        String sourceBucket,
        String prefix,
        List<String> keys,
        String destinationBucket,
        String destinationPrefix,
        String destinationKey,
        boolean overwrite,
        boolean ifMatch,
        String storageClass,
        boolean includeRecent) {

    static ChangeArguments of(JsonNode args) {
        String prefix = text(args, "sourcePrefix", "keyPrefix");
        String destinationBucket = text(args, "destinationBucket");
        return new ChangeArguments(
                uuid(args.path("connectionId")),
                text(args, "sourceBucket", "bucket"),
                prefix,
                keys(args),
                destinationBucket,
                destinationBucket != null && prefix != null
                        ? args.path("destinationPrefix").asString("")
                        : null,
                destinationBucket != null && prefix == null ? text(args, "destinationKey") : null,
                args.path("overwrite").asBoolean(false),
                !args.path("ifMatch").asString("").isBlank(),
                text(args, "storageClass"),
                args.path("includeRecent").asBoolean(false));
    }

    /** A copy or move: it writes in a destination. */
    boolean copiesOrMoves() {
        return destinationBucket != null;
    }

    private static List<String> keys(JsonNode args) {
        List<String> keys = new ArrayList<>();
        String single = text(args, "sourceKey", "key");
        if (single != null) {
            keys.add(single);
        }
        args.path("keys").forEach(key -> keys.add(key.asString("")));
        args.path("uploads").forEach(upload -> keys.add(upload.path("key").asString("")));
        return List.copyOf(keys);
    }

    private static String text(JsonNode args, String... names) {
        for (String name : names) {
            JsonNode value = args.path(name);
            if (value.isString() && !value.asString().isEmpty()) {
                return value.asString();
            }
        }
        return null;
    }

    private static UUID uuid(JsonNode value) {
        try {
            return value.isString() ? UUID.fromString(value.asString()) : null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
