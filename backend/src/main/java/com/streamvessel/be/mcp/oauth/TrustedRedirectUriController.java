package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * The signed-in user's trusted redirect URIs (docs/design-notes/mcp-oauth.md, Trusted redirect
 * URIs). Changing the list needs the web session: a packaged client's bearer reaches the rest of
 * /api/**, and must not be able to widen where the user's codes may go.
 */
@RestController
@RequestMapping("/api/mcp/oauth/trusted-redirect-uris")
@RequiredArgsConstructor
@Profile("server")
public class TrustedRedirectUriController {

    private final AuthService authService;
    private final TrustedRedirectUris trusted;
    private final RedirectUriPolicy policy;

    /** @param host the URI's host, which is what the page shows first */
    public record TrustedRedirectUriDto(UUID id, String uri, String host, Instant createdAt) {
        static TrustedRedirectUriDto from(McpTrustedRedirectUri row) {
            return new TrustedRedirectUriDto(
                    row.getId(), row.getUri(), RedirectUriPolicy.hostOf(row.getUri()), row.getCreatedAt());
        }
    }

    public record AddTrustedRedirectUriRequest(String uri) {}

    @GetMapping
    public List<TrustedRedirectUriDto> list() {
        return trusted.list(authService.getUser().getId()).stream()
                .map(TrustedRedirectUriDto::from)
                .toList();
    }

    @PostMapping
    public TrustedRedirectUriDto add(@RequestBody AddTrustedRedirectUriRequest request) {
        authService.requireWebSession();
        User user = authService.getUser();
        String uri =
                request == null || request.uri() == null ? null : request.uri().strip();
        if (uri != null && policy.serverWide(uri)) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "Every account can already sign in through this address.");
        }
        return TrustedRedirectUriDto.from(trusted.add(user, uri));
    }

    /** Also revokes every connection approved through the URI. A cross-user id is 404. */
    @DeleteMapping("/{id}")
    public void remove(@PathVariable UUID id) {
        authService.requireWebSession();
        if (!trusted.remove(authService.getUser().getId(), id)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
    }
}
