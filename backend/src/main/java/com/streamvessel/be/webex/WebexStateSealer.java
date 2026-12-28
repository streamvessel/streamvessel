package com.streamvessel.be.webex;

import com.streamvessel.be.recording.oauth.OAuthStateSealer;
import com.streamvessel.be.security.EncryptorService;
import java.time.Clock;
import org.springframework.stereotype.Component;

/**
 * Seals a Webex sign-in's state (OAuthStateSealer). Version {@code w1} and the salt label are fixed:
 * changing either makes every sign-in in flight unreadable.
 */
@Component
public class WebexStateSealer extends OAuthStateSealer<WebexKind> {

    public WebexStateSealer(EncryptorService encryptor, Clock clock) {
        super("Webex", "w1", "webex-oauth-state", WebexKind::fromWireName, encryptor, clock);
    }
}
