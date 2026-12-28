package com.streamvessel.be.recording;

import java.util.List;

/**
 * Users a rule names that the provider no longer has. Thrown by a walk once it has walked every other
 * user, so the run archives them and records the message as its error.
 */
public class MissingSourceUsersException extends RuntimeException {

    public MissingSourceUsersException(String provider, List<String> users) {
        super(provider + " no longer has " + String.join(", ", users) + ": remove them from the rule");
    }
}
