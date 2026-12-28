package com.streamvessel.be.publiclink;

import lombok.Getter;
import org.springframework.http.HttpStatus;

/** A public link refused: answered as {@code {"error": code}} by {@link PublicLinkExceptionHandler}. */
@Getter
public class PublicLinkException extends RuntimeException {

    static final String NOT_FOUND = "not_found";
    static final String EXPIRED = "expired";
    static final String PASSWORD_REQUIRED = "password_required";
    static final String WRONG_PASSWORD = "wrong_password"; // gitleaks:allow (an error code, not a password)
    static final String TOO_MANY_ATTEMPTS = "too_many_attempts";
    static final String FILE_LINK = "file_link";
    static final String ALREADY_SHARED = "already_shared";
    /** Adding a folder link needs the visitor's email, and their account has none. */
    static final String EMAIL_REQUIRED = "email_required";

    private final HttpStatus status;
    private final String code;
    private final long retryAfterSeconds;

    PublicLinkException(HttpStatus status, String code) {
        this(status, code, 0);
    }

    PublicLinkException(HttpStatus status, String code, long retryAfterSeconds) {
        super(code);
        this.status = status;
        this.code = code;
        this.retryAfterSeconds = retryAfterSeconds;
    }

    static PublicLinkException notFound() {
        return new PublicLinkException(HttpStatus.NOT_FOUND, NOT_FOUND);
    }
}
