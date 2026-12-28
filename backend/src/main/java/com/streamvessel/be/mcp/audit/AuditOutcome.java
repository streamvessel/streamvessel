package com.streamvessel.be.mcp.audit;

/** How a call ended. */
public enum AuditOutcome {
    /** The tool ran and answered. */
    OK,
    /** The tool ran and reported a failure to the model. */
    ERROR,
    /** The call never ran — refused by the rate limit before the tool was entered. */
    REFUSED
}
