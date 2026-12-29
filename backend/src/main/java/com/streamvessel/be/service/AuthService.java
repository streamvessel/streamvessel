package com.streamvessel.be.service;

import com.streamvessel.be.activity.ActingGateway;
import com.streamvessel.be.activity.ActivityChannel;
import com.streamvessel.be.activity.ActorKind;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.mcp.transport.McpTokenAuthentication;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.PrincipalEmail;
import com.streamvessel.be.security.client.ClientTokenAuthentication;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.user.OAuth2User;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
@RequiredArgsConstructor
public class AuthService {

    private final UserService userService;
    private final S3ConnectionService s3ConnectionService;
    private final S3ClientProvider s3ClientProvider;
    private final ConnectionShareService connectionShareService;

    public User getUser() {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        User user = userService.findSignedIn(authentication);
        if (user == null) {
            throw new NotAuthorizedException();
        }
        return user;
    }

    /**
     * Refuses a packaged client's bearer and an MCP token: for the routes that mint a credential,
     * change what one reaches or switch the MCP audit trail off, which need the web session even
     * though the client-token chain reaches the rest of /api/**.
     */
    public void requireWebSession() {
        refuseMcpToken();
        if (SecurityContextHolder.getContext().getAuthentication() instanceof ClientTokenAuthentication) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "This needs a web session");
        }
    }

    /** For a route the extension may use but an AI app may not; keeps it 403 should an MCP chain reach it. */
    public void refuseMcpToken() {
        if (SecurityContextHolder.getContext().getAuthentication() instanceof McpTokenAuthentication) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "This needs you, signed in to StreamVessel");
        }
    }

    /** The owner's own gateway, or — for a connection shared with the caller — one narrowed to the
     *  scopes they were granted. 404 when they have no access at all. */
    public StorageGateway getS3Client(UUID connectionId, String bucket) {
        return getActingS3Client(connectionId, bucket).gateway();
    }

    /** As {@link #getS3Client}, with the access it was built from, for a caller that records who acted. */
    public StorageAccess getS3Access(UUID connectionId, String bucket) {
        requireBucket(bucket);
        var access = connectionShareService.resolveAccess(getUser(), connectionId);
        return new StorageAccess(access, gatewayFor(access, bucket));
    }

    /** As {@link #getS3Client}, with who is calling, for the changes the connection's activity records. */
    public ActingGateway getActingS3Client(UUID connectionId, String bucket) {
        requireBucket(bucket);
        User user = getUser();
        var access = connectionShareService.resolveAccess(user, connectionId);
        StorageGateway gateway = gatewayFor(access, bucket);
        McpTokenAuthentication key =
                SecurityContextHolder.getContext().getAuthentication() instanceof McpTokenAuthentication mcp
                        ? mcp
                        : null;
        ConnectionActor actor = new ConnectionActor(
                connectionId,
                access.connection().getUserId(),
                user.getId(),
                access.owner() ? ActorKind.OWNER : ActorKind.RECIPIENT,
                key == null ? ActivityChannel.WEB : ActivityChannel.MCP,
                key == null ? null : key.getTokenId(),
                key == null ? null : key.getTokenName());
        return new ActingGateway(gateway, actor);
    }

    // Before the user is looked up: a blank bucket is a 400 whoever asks.
    private static void requireBucket(String bucket) {
        if (bucket == null || bucket.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A bucket is required");
        }
    }

    // UNRESTRICTED: a session caller carries no second restriction, where an MCP token does.
    private StorageGateway gatewayFor(ConnectionAccess access, String bucket) {
        return s3ClientProvider.getStorageGateway(access, Grant.UNRESTRICTED, bucket);
    }

    /** A caller's gateway to one connection and the access that shaped it. */
    public record StorageAccess(ConnectionAccess access, StorageGateway gateway) {}

    /** Owner-only: hands back the connection row itself, resolved by {@code (userId, connectionId)}
     *  rather than through {@link ConnectionShareService}, so it never resolves a share. A
     *  connection shared with the caller therefore answers the same not-found a wrong id would,
     *  never a 403 that would confirm it exists. Unlike {@link #getS3Client}, which returns a
     *  gateway and does serve shares, this is for a caller that needs the connection itself —
     *  its stored credentials (decryption still happens downstream, via {@link ConnectionSecrets})
     *  and other fields — rather than something to call S3 through. */
    public S3ConnectionEntity getConnection(UUID connectionId) {
        var user = getUser();
        return s3ConnectionService.getConnection(user.getId(), connectionId);
    }

    /**
     * Google and GitHub: the account holding the verified email, created on first sign-in. Identity
     * provider sign-ins use {@code UserIdentityService} instead.
     */
    @Transactional
    public User processOAuth2Login(Authentication authentication) {
        final var registrationId = ((OAuth2AuthenticationToken) authentication).getAuthorizedClientRegistrationId();
        final OAuth2User oAuth2User = (OAuth2User) authentication.getPrincipal();
        final var email = PrincipalEmail.of(authentication)
                .orElseThrow(() -> new NotAuthorizedException("The provider did not supply a verified email address"));
        User user = userService.getUserByEmail(email);
        if (user != null) {
            return user;
        }
        if ("google".equals(registrationId)) {
            return registerWithGoogle(email, oAuth2User);
        }
        if ("github".equals(registrationId)) {
            return registerWithGithub(email, oAuth2User);
        }
        throw new NotAuthorizedException("Provider with registrationId " + registrationId + " was not found");
    }

    private User registerWithGoogle(String email, OAuth2User oAuth2User) {
        return userService.createNewUser(
                email, oAuth2User.getAttribute("given_name"), oAuth2User.getAttribute("family_name"));
    }

    private User registerWithGithub(String email, OAuth2User oAuth2User) {
        // GitHub exposes a single display name, which many accounts leave empty —
        // fall back to the login handle rather than registering a nameless user.
        String name = oAuth2User.getAttribute("name");
        String displayName = (name == null || name.isBlank()) ? oAuth2User.getAttribute("login") : name.trim();
        String firstName = null;
        String lastName = null;
        if (displayName != null) {
            String[] parts = displayName.split("\\s+", 2);
            firstName = parts[0];
            lastName = parts.length > 1 ? parts[1] : null;
        }
        return userService.createNewUser(email, firstName, lastName);
    }
}
