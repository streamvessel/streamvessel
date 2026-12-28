package com.streamvessel.be.ee.provider.pickup;

import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import com.streamvessel.be.provider.ConsoleSessionFingerprint;
import com.streamvessel.be.util.Sha256;
import jakarta.servlet.http.HttpSession;
import java.util.Optional;
import org.springframework.stereotype.Component;

/**
 * The SHA-256 of the console session's temporary access key id, in lower-case hex, as the console
 * watcher works it out in the browser. It tells console sessions apart and cannot sign anyone in.
 */
@Component
@ConditionalOnBridgeMode
public class ConsoleFingerprint implements ConsoleSessionFingerprint {

    static final String ATTRIBUTE = "streamvessel.consoleSignIn.fingerprint";

    public static void keep(HttpSession session, String accessKeyId) {
        session.setAttribute(ATTRIBUTE, Sha256.hex(accessKeyId));
    }

    @Override
    public Optional<String> of(HttpSession session) {
        return session != null && session.getAttribute(ATTRIBUTE) instanceof String fingerprint
                ? Optional.of(fingerprint)
                : Optional.empty();
    }
}
