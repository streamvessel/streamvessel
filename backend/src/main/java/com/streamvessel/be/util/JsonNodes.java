package com.streamvessel.be.util;

import tools.jackson.databind.JsonNode;

/** Read helpers for a tree whose shape is not trusted. */
public final class JsonNodes {

    private JsonNodes() {}

    /**
     * @return the node's text, or null when it is absent, missing or any JSON type but a string —
     * so a caller never has to distinguish "no such field" from "a field holding a number".
     */
    public static String text(JsonNode node) {
        return node != null && node.isString() ? node.asString() : null;
    }
}
