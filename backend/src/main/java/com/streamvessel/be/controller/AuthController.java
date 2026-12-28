package com.streamvessel.be.controller;

import com.streamvessel.be.controller.dto.OtpRequestDto;
import com.streamvessel.be.controller.dto.OtpVerifyDto;
import com.streamvessel.be.controller.dto.OtpVerifyLinkDto;
import com.streamvessel.be.provider.ConsoleSessionFingerprint;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.UserSessionAuthentication;
import com.streamvessel.be.security.otp.LoginChallengeService;
import com.streamvessel.be.service.UserService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import jakarta.validation.Valid;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/auth")
@RequiredArgsConstructor
@Slf4j
public class AuthController {

    private final LoginChallengeService loginChallengeService;
    private final UserService userService;
    private final ObjectProvider<ConsoleSessionFingerprint> consoleFingerprint;

    /**
     * Whether the caller is signed in. A session signed in from the provider console also names that
     * console session's fingerprint ({@code consoleFingerprint}), which the web app compares with the
     * console watcher's.
     */
    @GetMapping
    public Map<String, Object> auth(HttpServletRequest request) {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if ("anonymousUser".equals(authentication.getName())) {
            return Map.of("status", false);
        }
        return Optional.ofNullable(consoleFingerprint.getIfAvailable())
                .flatMap(console -> console.of(request.getSession(false)))
                .<Map<String, Object>>map(fingerprint -> Map.of("status", true, "consoleFingerprint", fingerprint))
                .orElseGet(() -> Map.of("status", true));
    }

    @PostMapping("/otp/request")
    public ResponseEntity<Void> requestOtp(@Valid @RequestBody OtpRequestDto body, HttpServletRequest request) {
        loginChallengeService.request(body.email(), request.getRemoteAddr());
        // Always 202, whether or not the address has an account — anything else enumerates users.
        return ResponseEntity.accepted().build();
    }

    // <Object>, not <?>: a wildcard makes Optional.map infer a capture that orElseGet's Map body
    // cannot conform to, and the method stops compiling.
    @PostMapping("/otp/verify")
    public ResponseEntity<Object> verifyOtp(@Valid @RequestBody OtpVerifyDto body, HttpServletRequest request) {
        return loginChallengeService
                .verifyCode(body.email(), body.code(), request.getRemoteAddr())
                .map(email -> establishSession(email, request, "Invalid or expired code"))
                .orElseGet(() ->
                        ResponseEntity.status(401).body(Map.of("success", false, "error", "Invalid or expired code")));
    }

    @PostMapping("/otp/verify-link")
    public ResponseEntity<Object> verifyOtpLink(@Valid @RequestBody OtpVerifyLinkDto body, HttpServletRequest request) {
        return loginChallengeService
                .verifyLink(body.token(), request.getRemoteAddr())
                .map(email -> establishSession(email, request, "Invalid or expired link"))
                .orElseGet(() ->
                        ResponseEntity.status(401).body(Map.of("success", false, "error", "Invalid or expired link")));
    }

    private ResponseEntity<Object> establishSession(String email, HttpServletRequest request, String failureMessage) {
        User user = userService.resolveOrCreateByEmail(email);
        if (user == null) {
            // The null path of resolveOrCreateByEmail. The credential is already burned by now, so
            // it must read as the same generic verify rejection as any other, never a 500.
            return ResponseEntity.status(401).body(Map.of("success", false, "error", failureMessage));
        }

        HttpSession session = newSession(request);
        UserSessionAuthentication.of(
                        user.getId(),
                        UsernamePasswordAuthenticationToken.authenticated(
                                user.getEmail(), null, UserSessionAuthentication.USER_AUTHORITIES))
                .bindTo(session);

        return ResponseEntity.ok(Map.of(
                "success", true,
                "sessionId", session.getId(),
                "user", Map.of("email", user.getEmail())));
    }

    /** Drops any pre-auth session before creating the authenticated one (session fixation). */
    private HttpSession newSession(HttpServletRequest request) {
        HttpSession existing = request.getSession(false);
        if (existing != null) {
            existing.invalidate();
        }
        return request.getSession(true);
    }
}
