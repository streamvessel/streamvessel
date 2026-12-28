package com.streamvessel.be.util;

import java.time.Instant;
import java.time.temporal.ChronoUnit;

/** The XML a local stand-in for STS answers with, for tests that run the real STS client against it. */
public final class StsAnswers {

    private StsAnswers() {}

    /** An {@code AssumeRole} answer issuing these session keys until {@code expiry}, to the second. */
    public static String assumeRole(String accessKeyId, String secretKey, String sessionToken, Instant expiry) {
        return """
                <AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
                  <AssumeRoleResult>
                    <Credentials>
                      <AccessKeyId>%s</AccessKeyId>
                      <SecretAccessKey>%s</SecretAccessKey>
                      <SessionToken>%s</SessionToken>
                      <Expiration>%s</Expiration>
                    </Credentials>
                  </AssumeRoleResult>
                </AssumeRoleResponse>
                """.formatted(accessKeyId, secretKey, sessionToken, expiry.truncatedTo(ChronoUnit.SECONDS));
    }
}
