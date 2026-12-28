package com.streamvessel.be.install;

import com.streamvessel.be.security.SignInMethods;

/**
 * How a user signs in here.
 *
 * @param mode           which sign-in page to show
 * @param google         whether Google sign-in is offered
 * @param github         whether GitHub sign-in is offered
 * @param email          whether sign-in by email (code or magic link) is offered
 * @param consoleWatcher in {@code console-session} mode, the console watcher's URL: the hidden page
 *                       on the console's origin that tells the web app who is signed in there; null
 *                       otherwise
 */
public record SignIn(SignInMode mode, boolean google, boolean github, boolean email, String consoleWatcher) {

    /** Stream Vessel's own sign-in page, with the methods this install has. */
    static SignIn streamVessel(SignInMethods methods) {
        return new SignIn(SignInMode.STREAM_VESSEL_LOGIN, methods.google(), methods.github(), methods.email(), null);
    }
}
