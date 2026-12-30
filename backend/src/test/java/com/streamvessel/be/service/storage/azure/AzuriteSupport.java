package com.streamvessel.be.service.storage.azure;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Base64;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.utility.DockerImageName;
import software.amazon.awssdk.utils.http.SdkHttpUtils;

/**
 * One Azurite for every test in the JVM. {@code AZURITE_ENDPOINT} names one already running instead, started
 * with {@code AZURITE_ACCOUNTS=devaccount:<KEY>;versioned:<KEY>} and {@link #VERSIONING}.
 */
public final class AzuriteSupport {

    public static final String ACCOUNT = "devaccount";
    /** The same key, in an account that keeps versions. */
    public static final String VERSIONED_ACCOUNT = "versioned";

    private static final String VERSIONING = VERSIONED_ACCOUNT + ":{\"isBlobVersioningEnabled\":true}";
    /** Made up here, so no key of anyone's is in the tree. */
    public static final String KEY =
            Base64.getEncoder().encodeToString("a key only this test's Azurite knows".getBytes(StandardCharsets.UTF_8));

    private static final String SERVER = server();
    public static final String ENDPOINT = SERVER + "/" + ACCOUNT;
    public static final String VERSIONED_ENDPOINT = SERVER + "/" + VERSIONED_ACCOUNT;

    private AzuriteSupport() {}

    private static String server() {
        String running = System.getenv("AZURITE_ENDPOINT");
        if (running != null) {
            return running;
        }
        // The same port inside and out: Azurite copies a blob by reading it from the address it was given.
        int port = freePort();
        GenericContainer<?> azurite = new GenericContainer<>(DockerImageName.parse(pinnedImage()))
                .withEnv("AZURITE_ACCOUNTS", ACCOUNT + ":" + KEY + ";" + VERSIONED_ACCOUNT + ":" + KEY)
                .withCommand(
                        "azurite-blob",
                        "--blobHost",
                        "0.0.0.0",
                        "--blobPort",
                        String.valueOf(port),
                        "--skipApiVersionCheck",
                        "--accountConfigAsJson",
                        VERSIONING)
                .withExposedPorts(port);
        azurite.setPortBindings(List.of("127.0.0.1:" + port + ":" + port));
        azurite.start();
        // The address, not "localhost": Azurite takes the account from a host name and from the path of an IP.
        return "http://127.0.0.1:" + port;
    }

    private static int freePort() {
        try (ServerSocket socket = new ServerSocket(0)) {
            return socket.getLocalPort();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static String pinnedImage() {
        try {
            Matcher image = Pattern.compile("^\\s*image:\\s*(\\S+/azurite:\\d\\S*)", Pattern.MULTILINE)
                    .matcher(Files.readString(Path.of("compose.yaml")));
            if (!image.find()) {
                throw new IllegalStateException("compose.yaml must pin the azurite image to a release");
            }
            return image.group(1);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    public static String accountSas() {
        return accountSas(ACCOUNT, "rwdlacup");
    }

    public static String accountSas(String account, String permissions) {
        String expiry = inTwoHours();
        String toSign = String.join(
                "\n", account, permissions, "b", "sco", "", expiry, "", "https,http", AzureSignatures.VERSION, "", "");
        return "sv=" + AzureSignatures.VERSION + "&ss=b&srt=sco&sp=" + permissions + "&spr=https,http&se="
                + SdkHttpUtils.urlEncode(expiry) + "&sig=" + SdkHttpUtils.urlEncode(sign(toSign));
    }

    public static String containerSas(String container) {
        String expiry = inTwoHours();
        String toSign = String.join(
                "\n",
                "rcwdl",
                "",
                expiry,
                "/blob/" + ACCOUNT + "/" + container,
                "",
                "",
                "https,http",
                AzureSignatures.VERSION,
                "c",
                "",
                "",
                "",
                "",
                "",
                "",
                "");
        return "sv=" + AzureSignatures.VERSION + "&sr=c&sp=rcwdl&spr=https,http&se=" + SdkHttpUtils.urlEncode(expiry)
                + "&sig=" + SdkHttpUtils.urlEncode(sign(toSign));
    }

    private static String inTwoHours() {
        return Instant.now()
                .plus(2, ChronoUnit.HOURS)
                .truncatedTo(ChronoUnit.SECONDS)
                .toString();
    }

    private static String sign(String text) {
        return AzureSignatures.hmac(new AzureCredential.AccountKey(KEY), text);
    }
}
