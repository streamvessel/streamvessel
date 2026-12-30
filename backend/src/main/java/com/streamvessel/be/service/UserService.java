package com.streamvessel.be.service;

import com.streamvessel.be.controller.dto.settings.AccountDto;
import com.streamvessel.be.mcp.transport.McpTokenAuthentication;
import com.streamvessel.be.owner.SignUpRule;
import com.streamvessel.be.provider.ProviderProperties;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.PrincipalEmail;
import com.streamvessel.be.security.SignedInUser;
import com.streamvessel.be.util.NotFoundException;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

@Service
@RequiredArgsConstructor
public class UserService {

    private final UserRepository userRepository;
    private final ProviderProperties provider;
    private final SignUpRule signUpRule;

    public User getUserById(Long id) {
        return userRepository.findById(id).orElseThrow(NotFoundException::new);
    }

    /** Null where {@link #getUserById} 404s: a client token outlives a deleted account, and that
     *  is a failed authentication rather than a missing resource. */
    public User findById(Long id) {
        return userRepository.findById(id).orElse(null);
    }

    /**
     * The account an authentication belongs to, or null. Found by the user id it carries, never by
     * email. An authentication without an id (a session from before ids were stored, or one whose
     * sign-in failed midway) falls back to its verified email.
     */
    public User findSignedIn(Authentication authentication) {
        if (authentication instanceof McpTokenAuthentication) {
            // Its routes load the user through WebhookCallers, which checks the automations
            // permission first. Resolving it here would skip that check.
            return null;
        }
        Optional<Long> userId = SignedInUser.idOf(authentication);
        if (userId.isPresent()) {
            return findById(userId.get());
        }
        return PrincipalEmail.of(authentication).map(this::getUserByEmail).orElse(null);
    }

    public User getUserByEmail(String email) {
        if (email == null || email.isBlank()) {
            // A null would match "email IS NULL": an account with no email.
            return null;
        }
        return userRepository.findFirstByEmailIgnoreCaseOrderByIdAsc(email).orElse(null);
    }

    public void save(User user) {
        userRepository.save(user);
    }

    public AccountDto getAccountData(User user) {
        AccountDto accountDto = new AccountDto();
        accountDto.setId(user.getId());
        accountDto.setEmail(user.getEmail());
        accountDto.setFirstName(user.getFirstName());
        accountDto.setLastName(user.getLastName());
        accountDto.setAcceptedTermsOfService(user.getAcceptedTermsOfService());
        return accountDto;
    }

    @Transactional
    public void updateAccountData(User user, AccountDto accountDto) {
        user.setLastName(accountDto.getLastName());
        user.setFirstName(accountDto.getFirstName());
        user.setAcceptedTermsOfService(accountDto.getAcceptedTermsOfService());
        userRepository.save(user);
    }

    public User createNewUser(String email, String firstName, String lastName) {
        return userRepository.save(newUser(email, firstName, lastName));
    }

    /** Always on a dedicated install: the provider's terms cover its users. */
    public boolean getRegistrationCompleted(User user) {
        return provider.dedicated() || Boolean.TRUE.equals(user.getAcceptedTermsOfService());
    }

    /** Names an account that has neither a first nor a last name. */
    public User nameIfNameless(User user, String name) {
        if (StringUtils.hasText(user.getFirstName()) || StringUtils.hasText(user.getLastName())) {
            return user;
        }
        user.setFirstName(name);
        return userRepository.save(user);
    }

    /**
     * Email login has no name source, so new users start nameless and land in the same onboarding
     * gate as OAuth2 signups. Untransacted on purpose: the insert carries its own transaction, and
     * wrapping the method would only hold a second connection across it.
     *
     * @throws com.streamvessel.be.owner.SignUpClosedException when the address has no account and
     *         may not create one
     */
    public User resolveOrCreateByEmail(String email) {
        if (email == null || email.isBlank()) {
            return null;
        }
        Optional<User> existing = userRepository.findFirstByEmailIgnoreCaseOrderByIdAsc(email);
        if (existing.isPresent()) {
            return existing.get();
        }
        signUpRule.requireAllowed(email);
        try {
            return userRepository.saveAndFlush(newUser(email, null, null));
        } catch (DataIntegrityViolationException e) {
            // Concurrent first-time logins race here; uq_users_email settles it, so re-read.
            return userRepository.findFirstByEmailIgnoreCaseOrderByIdAsc(email).orElse(null);
        }
    }

    private static User newUser(String email, String firstName, String lastName) {
        User user = new User();
        user.setEmail(email);
        user.setFirstName(firstName);
        user.setLastName(lastName);
        user.setAcceptedTermsOfService(false);
        return user;
    }
}
