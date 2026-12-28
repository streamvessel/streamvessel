package com.streamvessel.be.ee.provider;

import java.time.Duration;

/** Bridge mode's settings the tests start from. */
public final class TestBridgeSettings {

    private TestBridgeSettings() {}

    public static BridgeSettings bridge() {
        return reading(lookup());
    }

    /** Bridge mode that reads users as {@code lookup} says. */
    public static BridgeSettings reading(BridgeSettings.Lookup lookup) {
        return reading(lookup, noRoot());
    }

    /** Bridge mode that reads users as {@code lookup} says, and lets {@code root} sign in. */
    public static BridgeSettings reading(BridgeSettings.Lookup lookup, BridgeSettings.Root root) {
        return new BridgeSettings(signer(), lookup, signIn(), root);
    }

    public static BridgeSettings.Signer signer() {
        return new BridgeSettings.Signer(
                "https://console.provider.test/be/provider/issuer",
                "stream-vessel",
                Duration.ofMinutes(5),
                "policy",
                Duration.ofDays(30),
                Duration.ofHours(1));
    }

    public static BridgeSettings.SignIn signIn() {
        return new BridgeSettings.SignIn(
                "https://console.provider.test/stream-vessel/pickup.html",
                "https://console.provider.test/stream-vessel/watcher.html",
                Duration.ofMinutes(5));
    }

    public static BridgeSettings.Lookup lookup() {
        return new BridgeSettings.Lookup("https://s3.provider.test", "lookup-only", Duration.ofMinutes(5));
    }

    /** Root does not sign in: the default. */
    public static BridgeSettings.Root noRoot() {
        return new BridgeSettings.Root(null, "readwrite");
    }
}
