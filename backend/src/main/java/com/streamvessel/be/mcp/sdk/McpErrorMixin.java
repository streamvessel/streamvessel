package com.streamvessel.be.mcp.sdk;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import io.modelcontextprotocol.spec.McpError;
import org.springframework.boot.jackson.JacksonMixin;

/**
 * Keeps the MCP transport's own errors from serializing a Java stack trace to the caller.
 * {@code McpError} is a {@code RuntimeException} the transport hands straight to {@code
 * ServerResponse.body(...)}, so Jackson writes it as a bean — 80+ frames spelling out the whole
 * {@code /mcp} filter chain on every transport-level refusal. {@code
 * server.error.include-stacktrace=never} does not reach it: this is a response <em>body object</em>,
 * not an error page.
 */
@JacksonMixin(type = McpError.class)
@JsonIgnoreProperties({"stackTrace", "cause", "suppressed", "localizedMessage"})
abstract class McpErrorMixin {}
