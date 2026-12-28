package com.streamvessel.be.mcp;

/** Surfaces to the model as a tool error (isError: true), never as a transport failure. */
public class McpToolException extends RuntimeException {

    public McpToolException(String message) {
        super(message);
    }
}
