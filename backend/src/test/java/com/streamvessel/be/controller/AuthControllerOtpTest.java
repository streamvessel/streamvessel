package com.streamvessel.be.controller;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.OtpRequestDto;
import com.streamvessel.be.controller.dto.OtpVerifyDto;
import com.streamvessel.be.email.EmailDeliveryException;
import com.streamvessel.be.email.EmailSender;
import com.streamvessel.be.email.EmailShell;
import com.streamvessel.be.provider.ConsoleSessionFingerprint;
import com.streamvessel.be.repository.LoginChallengeRepository;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.UserSessionAuthentication;
import com.streamvessel.be.security.otp.LoginChallengeService;
import com.streamvessel.be.security.otp.LoginCodeMailer;
import com.streamvessel.be.security.otp.MagicLinkBuilder;
import com.streamvessel.be.security.otp.OtpProperties;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.util.OptionalBean;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;

/** Constructs AuthController directly with mocked I/O — these two failure paths need no context. */
class AuthControllerOtpTest {

    private AuthController controllerWith(LoginChallengeService loginChallengeService, UserService userService) {
        return new AuthController(
                loginChallengeService, userService, OptionalBean.none(ConsoleSessionFingerprint.class));
    }

    @Test
    void requestReturns202EvenWhenTheMailProviderFails() {
        LoginChallengeRepository repository = mock(LoginChallengeRepository.class);
        when(repository.findLive(anyString(), any())).thenReturn(Optional.empty());
        EmailSender emailSender = mock(EmailSender.class);
        // What a Resend outage or recipient rejection looks like from here.
        doThrow(new EmailDeliveryException("boom", new RuntimeException("boom")))
                .when(emailSender)
                .send(anyString(), anyString(), anyString());
        LoginCodeMailer mailer = new LoginCodeMailer(
                emailSender,
                new MagicLinkBuilder(HTTPS_APP_STREAMVESSEL_TEST),
                new OtpProperties(600, (short) 5, 5, 20, 10, 5),
                new EmailShell(HTTPS_APP_STREAMVESSEL_TEST, "", ""));
        LoginChallengeService loginChallengeService = new LoginChallengeService(
                repository,
                new BCryptPasswordEncoder(4),
                mailer,
                new OtpProperties(600, (short) 5, 5, 20, 10, 5),
                Clock.fixed(Instant.parse("2026-08-11T10:00:00Z"), ZoneOffset.UTC));
        AuthController controller = controllerWith(loginChallengeService, mock(UserService.class));

        ResponseEntity<Void> response =
                controller.requestOtp(new OtpRequestDto("user@example.com"), new MockHttpServletRequest());

        assertThat(response.getStatusCode().value()).isEqualTo(202);
    }

    @Test
    void verifyReturns401InsteadOfNpeWhenUserResolutionRacesToNull() {
        LoginChallengeService loginChallengeService = mock(LoginChallengeService.class);
        when(loginChallengeService.verifyCode(eq("user@example.com"), eq("123456"), any()))
                .thenReturn(Optional.of("user@example.com"));
        UserService userService = mock(UserService.class);
        // resolveOrCreateByEmail's null path: the insert lost the race and the re-read also missed.
        when(userService.resolveOrCreateByEmail("user@example.com")).thenReturn(null);
        AuthController controller = controllerWith(loginChallengeService, userService);

        ResponseEntity<Object> response =
                controller.verifyOtp(new OtpVerifyDto("user@example.com", "123456"), new MockHttpServletRequest());

        // The code is already burned, so this must read as an ordinary verify rejection, not a 500.
        assertThat(response.getStatusCode().value()).isEqualTo(401);
        assertThat(response.getBody()).isEqualTo(Map.of("success", false, "error", "Invalid or expired code"));
    }

    /** The session carries the account id; its name is still the email. */
    @Test
    void aVerifiedCodeLeavesASessionCarryingTheAccountId() {
        LoginChallengeService loginChallengeService = mock(LoginChallengeService.class);
        when(loginChallengeService.verifyCode(eq("user@example.com"), eq("123456"), any()))
                .thenReturn(Optional.of("user@example.com"));
        UserService userService = mock(UserService.class);
        User user = new User();
        user.setId(42L);
        user.setEmail("user@example.com");
        when(userService.resolveOrCreateByEmail("user@example.com")).thenReturn(user);
        MockHttpServletRequest request = new MockHttpServletRequest();

        try {
            ResponseEntity<Object> response = controllerWith(loginChallengeService, userService)
                    .verifyOtp(new OtpVerifyDto("user@example.com", "123456"), request);

            assertThat(response.getStatusCode().value()).isEqualTo(200);
            SecurityContext saved = (SecurityContext)
                    request.getSession().getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY);
            assertThat(saved.getAuthentication()).isInstanceOfSatisfying(UserSessionAuthentication.class, bound -> {
                assertThat(bound.getUserId()).isEqualTo(42L);
                assertThat(bound.getName()).isEqualTo("user@example.com");
            });
        } finally {
            SecurityContextHolder.clearContext();
        }
    }
}
