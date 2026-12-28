package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.util.Sha256;
import java.time.Instant;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * What the consent page shows about the client asking, beyond the client id, scope and state the
 * framework's redirect carries. Signed-in only, like the page: registration is open, so this reveals
 * nothing a registrant did not choose, but there is no reason to serve it anonymously.
 */
@RestController
@RequestMapping("/api/mcp/oauth/clients")
@RequiredArgsConstructor
@Profile("server")
public class McpOAuthClientController {

    private final McpOAuthClients clients;
    private final McpOAuthAuthorizationRepository authorizations;
    private final RedirectUriPolicy redirects;
    private final TrustedRedirectUris trusted;

    /** Why a request's redirect URI may receive a code. */
    public enum RedirectBasis {
        /** On the server-wide allowlist: every account may use it. */
        ALLOWLISTED,
        /** http to this computer. */
        LOOPBACK,
        /** On the signed-in user's own list, since {@code trustedSince}. */
        TRUSTED
    }

    /**
     * @param name           self-declared by whoever registered; the page must say so
     * @param redirectHosts  every host the client registered
     * @param loopbackOnly   true when the code ends on this computer, where any local program could
     *                       be listening, which deserves a stronger warning: loopback, and the
     *                       redirectors that only forward there (RedirectUriPolicy#endsOnThisComputer).
     *                       For this request's redirect when {@code state} was given, else for every
     *                       registered one
     * @param documentHost   for a client described by a metadata document, the host that publishes
     *                       it, which, unlike the name, the client cannot choose; null for a
     *                       registered one
     * @param redirectHost   the host this request sends the code to; null without {@code state}
     * @param redirectBasis  why that host may receive it; null without {@code state}
     * @param trustedSince   when the user trusted it, for {@code TRUSTED}
     */
    public record ClientInfo(
            String clientId,
            String name,
            List<String> redirectHosts,
            boolean loopbackOnly,
            String documentHost,
            String redirectHost,
            RedirectBasis redirectBasis,
            Instant trustedSince) {}

    /**
     * The form every client id fits: a metadata document's id is a URL, and its slashes cannot
     * travel in a path segment, where the servlet container refuses an encoded one. With the
     * framework's consent {@code state}, also where this request sends the code and why; 404 for a
     * state that is not this user's pending consent for this client.
     */
    @GetMapping
    public ClientInfo describeByQuery(@RequestParam String clientId, @RequestParam(required = false) String state) {
        RegisteredClient client = client(clientId);
        if (state == null) {
            return describe(client, null, null, null);
        }
        String redirectUri = pendingRedirect(client, state);
        RedirectBasis basis;
        Instant since = null;
        if (redirects.allowlisted(redirectUri)) {
            basis = RedirectBasis.ALLOWLISTED;
        } else if (redirects.serverWide(redirectUri)) {
            basis = RedirectBasis.LOOPBACK;
        } else {
            var row = trusted.find(SecurityContextHolder.getContext().getAuthentication(), redirectUri)
                    .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
            basis = RedirectBasis.TRUSTED;
            since = row.getCreatedAt();
        }
        return describe(client, redirectUri, basis, since);
    }

    @GetMapping("/{clientId}")
    public ClientInfo describe(@PathVariable String clientId) {
        return describe(client(clientId), null, null, null);
    }

    private RegisteredClient client(String clientId) {
        RegisteredClient client = clients.findByClientId(clientId);
        if (client == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
        return client;
    }

    /** The redirect URI of the signed-in user's pending consent for this client, looked up as the framework does. */
    private String pendingRedirect(RegisteredClient client, String state) {
        String hash = Sha256.hex(state);
        Authentication signedIn = SecurityContextHolder.getContext().getAuthentication();
        return authorizations
                .findByAnyHash(hash)
                .filter(row -> hash.equals(row.getStateHash()))
                .filter(row -> row.getRegisteredClientId().equals(client.getId()))
                .filter(row -> signedIn != null && row.getPrincipalName().equals(signedIn.getName()))
                .map(McpOAuthAuthorization::getRequestRedirectUri)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    private static ClientInfo describe(
            RegisteredClient client, String redirectUri, RedirectBasis basis, Instant trustedSince) {
        List<String> hosts = client.getRedirectUris().stream()
                .map(RedirectUriPolicy::hostOf)
                .distinct()
                .toList();
        boolean loopbackOnly = redirectUri != null
                ? RedirectUriPolicy.endsOnThisComputer(redirectUri)
                : !hosts.isEmpty() && client.getRedirectUris().stream().allMatch(RedirectUriPolicy::endsOnThisComputer);
        return new ClientInfo(
                client.getClientId(),
                client.getClientName(),
                hosts,
                loopbackOnly,
                ClientMetadataDocuments.isDocumentUrl(client.getClientId())
                        ? RedirectUriPolicy.hostOf(client.getClientId())
                        : null,
                redirectUri == null ? null : RedirectUriPolicy.hostOf(redirectUri),
                basis,
                trustedSince);
    }
}
