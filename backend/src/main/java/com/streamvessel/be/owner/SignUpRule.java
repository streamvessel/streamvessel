package com.streamvessel.be.owner;

import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.util.Emails;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Who may create an account. Anyone, unless {@code app.auth.sign-up.enabled} is off: then only the
 * owner and people someone has shared storage with. Existing accounts always sign in.
 */
@Component
public class SignUpRule {

    private final boolean openToAnyone;
    private final OwnerProperties owner;
    private final ConnectionShareRepository shares;
    private final FeatureSwitches features;

    public SignUpRule(
            @Value("${app.auth.sign-up.enabled:true}") boolean openToAnyone,
            OwnerProperties owner,
            ConnectionShareRepository shares,
            FeatureSwitches features) {
        this.openToAnyone = openToAnyone;
        this.owner = owner;
        this.shares = shares;
        this.features = features;
    }

    /** {@code verifiedEmail} must be proven the caller's: the refusal says whether it was invited. */
    public void requireAllowed(String verifiedEmail) {
        if (openToAnyone) {
            return;
        }
        String email = Emails.normalize(verifiedEmail);
        if (!email.isEmpty() && (email.equals(owner.email()) || invited(email))) {
            return;
        }
        throw new SignUpClosedException();
    }

    private boolean invited(String email) {
        return features.sharing() && shares.existsByRecipientEmail(email);
    }
}
