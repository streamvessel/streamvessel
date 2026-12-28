package com.streamvessel.be.webhook.dto;

import com.streamvessel.be.util.HttpTokens;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * An extra header sent with every delivery, for targets that check a header instead of a
 * signature. The name must be an HTTP token. The service refuses names that would steer the
 * request with {@code HeaderNotAllowed}: {@code Host}, {@code Content-Length},
 * {@code Transfer-Encoding}, {@code Connection}, the three {@code webhook-*} and any
 * {@code Proxy-*}. The value allows only visible ASCII, space and tab, so no line break or control
 * character gets through. Stored encrypted; returned only by reveal.
 */
public record HeaderRequest(
        @NotBlank @Size(max = Limits.HEADER_NAME_MAX) @Pattern(regexp = HttpTokens.TOKEN)
        String name,

        @NotBlank @Size(max = Limits.HEADER_VALUE_MAX) @Pattern(regexp = Limits.HEADER_VALUE)
        String value) {}
