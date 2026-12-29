package com.streamvessel.be.owner;

/** The address is the caller's own, but this server creates no account for it ({@link SignUpRule}). */
public class SignUpClosedException extends RuntimeException {

    /** The web app shows its own message for this code. */
    public static final String ERROR_CODE = "SignUpClosed";

    public SignUpClosedException() {
        super("This server does not accept new accounts. Ask its owner for an invitation.");
    }
}
