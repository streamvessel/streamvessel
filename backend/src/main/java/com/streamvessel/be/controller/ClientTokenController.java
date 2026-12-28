package com.streamvessel.be.controller;

import com.streamvessel.be.controller.dto.ClientCodeExchangeDto;
import com.streamvessel.be.controller.dto.ClientTokenDto;
import com.streamvessel.be.controller.dto.OtpRequestDto;
import com.streamvessel.be.controller.dto.OtpVerifyDto;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.client.ClientAuthCodeService;
import com.streamvessel.be.security.client.ClientTokenAuthentication;
import com.streamvessel.be.security.client.ClientTokenService;
import com.streamvessel.be.security.client.ExchangeAttemptLimiter;
import com.streamvessel.be.security.client.MintedClientToken;
import com.streamvessel.be.security.otp.LoginChallengeService;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.util.NotFoundException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

/**
 * Sign-in for packaged clients (the Chrome extension; the desktop app later). Unlike
 * {@code AuthController}'s OTP endpoints these establish no HttpSession — the client holds a bearer
 * token instead — and unlike them they are CSRF-exempt, which is safe only because nothing is
 * planted in the browser. The OTP endpoints go through LoginChallengeService so its ceilings still
 * apply; the OAuth exchange has its own, since the code it spends was issued by a completed login
 * rather than requested by the caller.
 *
 * Nothing here may become {@code @Transactional} — see "Transactions" in
 * docs/design-notes/client-token-auth.md.
 */
@RestController
@RequestMapping("/auth/token")
@RequiredArgsConstructor
public class ClientTokenController {

    private final LoginChallengeService loginChallengeService;
    private final ClientTokenService clientTokenService;
    private final ClientAuthCodeService clientAuthCodeService;
    private final ExchangeAttemptLimiter exchangeAttemptLimiter;
    private final UserService userService;

    @PostMapping("/otp/request")
    public ResponseEntity<Void> requestCode(@Valid @RequestBody OtpRequestDto body, HttpServletRequest request) {
        loginChallengeService.request(body.email(), request.getRemoteAddr());
        // Always 202, whether or not the address has an account — anything else enumerates users.
        return ResponseEntity.accepted().build();
    }

    @PostMapping("/otp")
    public ResponseEntity<Object> exchangeCode(@Valid @RequestBody OtpVerifyDto body, HttpServletRequest request) {
        return loginChallengeService
                .verifyCode(body.email(), body.code(), request.getRemoteAddr())
                .map(email -> issueToken(userService.resolveOrCreateByEmail(email)))
                .orElseGet(ClientTokenController::invalidOrExpiredCode);
    }

    /**
     * Trades the one-shot code from a completed OAuth sign-in for a bearer token. Every refusal is
     * the same 401 — a code that never existed, one already spent and one whose verifier does not
     * match must not be distinguishable.
     */
    @PostMapping("/exchange")
    public ResponseEntity<Object> exchangeAuthCode(
            @Valid @RequestBody ClientCodeExchangeDto body, HttpServletRequest request) {
        if (!exchangeAttemptLimiter.allow(request.getRemoteAddr())) {
            return ResponseEntity.status(429).body(Map.of("success", false, "error", "Too many attempts"));
        }
        return clientAuthCodeService
                .redeem(body.code(), body.codeVerifier())
                .map(userId -> issueToken(userOrNull(userId)))
                .orElseGet(ClientTokenController::invalidOrExpiredCode);
    }

    private User userOrNull(Long userId) {
        try {
            return userService.getUserById(userId);
        } catch (NotFoundException e) {
            // A code can outlive the account that earned it. That is the same spent-credential
            // rejection as any other, not the 404 getUserById raises for a missing row.
            return null;
        }
    }

    @DeleteMapping
    public ResponseEntity<Void> revoke(Authentication authentication) {
        // The catch-all chain also claims this route for session users, so the cast is not guaranteed.
        if (!(authentication instanceof ClientTokenAuthentication clientToken)) {
            return ResponseEntity.status(401).build();
        }
        clientTokenService.revoke(clientToken.getTokenId());
        return ResponseEntity.noContent().build();
    }

    private static ResponseEntity<Object> invalidOrExpiredCode() {
        return ResponseEntity.status(401).body(Map.of("success", false, "error", "Invalid or expired code"));
    }

    private ResponseEntity<Object> issueToken(User user) {
        if (user == null) {
            // resolveOrCreateByEmail can answer null, and a user id can outlive its row. The
            // credential is already spent by now, so this must read as the same generic rejection
            // as any other, never a 500.
            return invalidOrExpiredCode();
        }
        MintedClientToken minted = clientTokenService.mint(user.getId());
        return ResponseEntity.ok(new ClientTokenDto(
                minted.plaintext(),
                minted.token().getExpiresAt(),
                // Map.of refuses null, and an account may have no email.
                user.getEmail() == null ? Map.of() : Map.of("email", user.getEmail())));
    }
}
