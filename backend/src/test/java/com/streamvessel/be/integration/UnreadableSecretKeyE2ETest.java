package com.streamvessel.be.integration;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.equalTo;

import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.encrypt.Encryptors;

/**
 * On the wire: a stored secret key that will not decrypt must reach the browser as a
 * 409 the front end can act on, not a 500.
 *
 * <p>Asserted over the socket because the status and the error code are the contract the front end
 * branches on — a service-level assertion would not catch an advice that never registers.
 */
class UnreadableSecretKeyE2ETest extends AbstractS3E2ETest {

    private static final String EMAIL = "unreadable-secret@test.com";
    private static final String SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

    private UUID connectionId;
    private Long userId;
    private Session session;

    @BeforeEach
    void seed() {
        userId = seedUser(EMAIL);
        // Unrestricted: the buckets lookup resolves to a live listing, which is
        // the path that decrypts.
        connectionId = seedConnection(userId, "unreadable");
        storeASecretEncryptedUnderADifferentPassword();
        session = login(EMAIL);
    }

    @Test
    void listingBuckets_whenTheStoredSecretWillNotDecrypt_answers409NamingTheConnectionAndTheRemedy() {
        as(session)
                .when()
                .get("/api/s3/connections/{id}/buckets", connectionId)
                .then()
                .statusCode(409)
                .body("connectionId", equalTo(connectionId.toString()))
                .body("fieldErrors[0].field", equalTo("secretKey"))
                .body("fieldErrors[0].errorCode", equalTo("SecretKeyUnreadable"))
                .body("message", containsString("re-enter"));
    }

    /**
     * Legacy {@code delux} ciphertext whose master password no longer
     * matches. Written straight to the column, because no supported call path can produce it.
     */
    private void storeASecretEncryptedUnderADifferentPassword() {
        var connection =
                s3ConnectionRepository.findByIdAndUserId(connectionId, userId).orElseThrow();
        connection.setSecretKey(Encryptors.delux("a-master-password-that-no-longer-matches", connection.getSalt())
                .encrypt(SECRET));
        s3ConnectionRepository.save(connection);
    }
}
