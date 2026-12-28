package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextImpl;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.session.FindByIndexNameSessionRepository;
import org.springframework.session.Session;
import org.springframework.session.jdbc.JdbcIndexedSessionRepository;
import org.springframework.test.context.ActiveProfiles;

/**
 * Sessions are stored in the V032 tables, so a signed-in browser survives a redeploy. Run against
 * the Flyway-created schema rather than Spring Session's own script, which is what the H2 tier gets.
 */
@SpringBootTest
@ActiveProfiles("flyway-it")
class HttpSessionStoreIT extends AbstractPostgresIT {

    private static final String SECURITY_CONTEXT = HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY;

    @Autowired
    private JdbcIndexedSessionRepository repository;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    private FindByIndexNameSessionRepository<Session> sessions;

    @BeforeEach
    @SuppressWarnings({"rawtypes", "unchecked"})
    void clearSessions() {
        // JdbcSession is package-private, so the tests reach it through the interface it implements.
        sessions = (FindByIndexNameSessionRepository) repository;
        jdbcTemplate.update("DELETE FROM spring_session");
    }

    @Test
    void anOtpSignInReadsBackFromTheDatabase_findableByItsEmail() {
        // Longer than Spring Session's stock VARCHAR(100), within users.email's 255.
        String email = "a".repeat(140) + "@example.com";
        Session session = sessions.createSession();
        session.setAttribute(
                SECURITY_CONTEXT,
                new SecurityContextImpl(UsernamePasswordAuthenticationToken.authenticated(
                        email, null, List.of(new SimpleGrantedAuthority("ROLE_USER")))));
        sessions.save(session);

        Session loaded = sessions.findById(session.getId());

        assertThat(loaded).isNotNull();
        SecurityContext context = loaded.getAttribute(SECURITY_CONTEXT);
        assertThat(context.getAuthentication().getName()).isEqualTo(email);
        assertThat(sessions.findByIndexNameAndIndexValue(
                        FindByIndexNameSessionRepository.PRINCIPAL_NAME_INDEX_NAME, email))
                .containsOnlyKeys(session.getId());
    }

    @Test
    void anOAuthSignInReadsBackFromTheDatabase() {
        var user = new DefaultOAuth2User(
                List.of(new SimpleGrantedAuthority("OAUTH2_USER")),
                Map.of("sub", "1234567890", "email", "someone@example.com", "email_verified", true),
                "sub");
        Session session = sessions.createSession();
        session.setAttribute(
                SECURITY_CONTEXT,
                new SecurityContextImpl(new OAuth2AuthenticationToken(user, user.getAuthorities(), "google")));
        sessions.save(session);

        SecurityContext context = sessions.findById(session.getId()).getAttribute(SECURITY_CONTEXT);

        assertThat(context.getAuthentication()).isInstanceOfSatisfying(OAuth2AuthenticationToken.class, token -> {
            assertThat(token.getAuthorizedClientRegistrationId()).isEqualTo("google");
            assertThat(token.getPrincipal().<String>getAttribute("email")).isEqualTo("someone@example.com");
        });
    }

    /** After an upgrade that breaks a stored class: the browser is signed out, not answered 500. */
    @Test
    void anAttributeThatNoLongerDeserializesReadsAsAbsent() {
        Session session = sessions.createSession();
        session.setAttribute(SECURITY_CONTEXT, new SecurityContextImpl());
        sessions.save(session);
        jdbcTemplate.update("UPDATE spring_session_attributes SET attribute_bytes = ?", new byte[] {1, 2, 3});

        Session loaded = sessions.findById(session.getId());

        assertThat(loaded.<Object>getAttribute(SECURITY_CONTEXT)).isNull();
    }

    /** The cleanup deletes only spring_session rows; V032's cascade is what removes the attributes. */
    @Test
    void cleanupOfAnExpiredSessionTakesItsAttributesWithIt() {
        Session session = sessions.createSession();
        session.setAttribute("anything", "value");
        session.setLastAccessedTime(Instant.now().minus(Duration.ofDays(30)));
        sessions.save(session);
        assertThat(attributeRows()).isPositive();

        repository.cleanUpExpiredSessions();

        assertThat(sessions.findById(session.getId())).isNull();
        assertThat(attributeRows()).isZero();
    }

    private Integer attributeRows() {
        return jdbcTemplate.queryForObject("SELECT count(*) FROM spring_session_attributes", Integer.class);
    }
}
