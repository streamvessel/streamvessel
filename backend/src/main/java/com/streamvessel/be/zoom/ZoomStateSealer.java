package com.streamvessel.be.zoom;

import com.streamvessel.be.recording.oauth.OAuthStateSealer;
import com.streamvessel.be.security.EncryptorService;
import java.time.Clock;
import org.springframework.stereotype.Component;

/**
 * Seals a Zoom sign-in's state (OAuthStateSealer). Version {@code z1} and the salt label are fixed:
 * changing either makes every sign-in in flight unreadable.
 */
@Component
public class ZoomStateSealer extends OAuthStateSealer<ZoomKind> {

    public ZoomStateSealer(EncryptorService encryptor, Clock clock) {
        super("Zoom", "z1", "zoom-oauth-state", ZoomKind::fromWireName, encryptor, clock);
    }
}
