package com.streamvessel.be.assistant.aiservice;

import java.net.URI;

/**
 * Where one call goes and with which key. {@code baseUrl} is the AI service's API root: for Anthropic
 * the host, for OpenAI and compatible services the root that {@code /chat/completions} hangs off.
 */
public record AiServiceEndpoint(AiServiceKind kind, URI baseUrl, String model, String apiKey) {

    public static final URI ANTHROPIC_URL = URI.create("https://api.anthropic.com");
    public static final URI OPENAI_URL = URI.create("https://api.openai.com/v1");

    /** The kind's own URL, or the user's for {@link AiServiceKind#OPENAI_COMPATIBLE}. */
    public static AiServiceEndpoint of(AiServiceKind kind, URI userUrl, String model, String apiKey) {
        URI base =
                switch (kind) {
                    case ANTHROPIC -> ANTHROPIC_URL;
                    case OPENAI -> OPENAI_URL;
                    case OPENAI_COMPATIBLE -> userUrl;
                };
        return new AiServiceEndpoint(kind, base, model, apiKey);
    }

    /** Never prints the key. */
    @Override
    public String toString() {
        return "AiServiceEndpoint[kind=" + kind + ", baseUrl=" + baseUrl + ", model=" + model + "]";
    }
}
