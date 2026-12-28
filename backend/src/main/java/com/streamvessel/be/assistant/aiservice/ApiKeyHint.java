package com.streamvessel.be.assistant.aiservice;

import java.util.regex.Pattern;

/**
 * What the AI services form may show of a saved key: its last four characters, as the Anthropic and
 * OpenAI consoles do, so the user can match it there. Only for a key of at least {@link #MIN_LENGTH}
 * characters, where four give little away; a short key, such as a local server's {@code sk-1234},
 * gets none. Never the prefix: the kind says the provider, and a prefix is not always known.
 */
public final class ApiKeyHint {

    static final int MIN_LENGTH = 24;

    private static final Pattern SHOWN = Pattern.compile("[A-Za-z0-9_-]{4}");

    private ApiKeyHint() {}

    /** The hint for a stripped key, or null. */
    public static String of(String key) {
        if (key == null || key.length() < MIN_LENGTH) {
            return null;
        }
        String end = key.substring(key.length() - 4);
        return SHOWN.matcher(end).matches() ? end : null;
    }
}
