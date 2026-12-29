package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

class OwnerAccountMaskTest {

    @Test
    void anIamUserLosesTheAccountAndTheUserName() {
        assertThat(OwnerAccountMask.mask("User: arn:aws:iam::123456789012:user/streamvessel-app is not authorized "
                        + "to perform: s3:GetObject on resource: \"arn:aws:s3:::media/clip.mp4\""))
                .isEqualTo("User: arn:aws:iam::***:user/*** is not authorized to perform: s3:GetObject "
                        + "on resource: \"arn:aws:s3:::media/clip.mp4\"");
    }

    @Test
    void anIamUserOnAPathLosesEveryNameOnIt() {
        assertThat(OwnerAccountMask.mask("User: arn:aws:iam::123456789012:user/division/team/bob is not authorized"))
                .isEqualTo("User: arn:aws:iam::***:user/***/***/*** is not authorized");
    }

    @Test
    void anAssumedRoleLosesTheRoleAndTheSessionName() {
        assertThat(
                        OwnerAccountMask.mask(
                                "User: arn:aws:sts::123456789012:assumed-role/uploader/alice@example.test is not authorized "
                                        + "to perform: s3:PutObject because no identity-based policy allows the s3:PutObject action"))
                .isEqualTo("User: arn:aws:sts::***:assumed-role/***/*** is not authorized to perform: s3:PutObject "
                        + "because no identity-based policy allows the s3:PutObject action");
    }

    @Test
    void theRootPrincipalKeepsTheWordRoot() {
        assertThat(OwnerAccountMask.mask(
                        "User: arn:aws:iam::123456789012:root is not authorized to perform: s3:GetObject"))
                .isEqualTo("User: arn:aws:iam::***:root is not authorized to perform: s3:GetObject");
    }

    @Test
    void anotherPartitionIsMaskedTheSameWay() {
        assertThat(OwnerAccountMask.mask("User: arn:aws-us-gov:iam::123456789012:role/reader is not authorized"))
                .isEqualTo("User: arn:aws-us-gov:iam::***:role/*** is not authorized");
    }

    @Test
    void aNonPrincipalArnKeepsItsResourceButLosesTheAccount() {
        assertThat(
                        OwnerAccountMask.mask(
                                "not authorized to perform: kms:Decrypt on resource: arn:aws:kms:us-east-1:123456789012:key/abcd-ef."))
                .isEqualTo(
                        "not authorized to perform: kms:Decrypt on resource: arn:aws:kms:us-east-1:***:key/abcd-ef.");
    }

    @Test
    void theSentencePeriodAfterAnArnSurvives() {
        assertThat(OwnerAccountMask.mask("Denied for arn:aws:iam::123456789012:user/app."))
                .isEqualTo("Denied for arn:aws:iam::***:user/***.");
    }

    @Test
    void aBareAccountIdIsMasked() {
        assertThat(OwnerAccountMask.mask("The bucket is owned by account 123456789012, not yours."))
                .isEqualTo("The bucket is owned by account ***, not yours.");
        assertThat(OwnerAccountMask.mask("Account 1234-5678-9012 has no access"))
                .isEqualTo("Account *** has no access");
    }

    @Test
    void aTwelveDigitRunInsideALongerTokenIsLeftAlone() {
        String requestId = "Request ID: AB123456789012CD, size 1234567890123";

        assertThat(OwnerAccountMask.mask(requestId)).isEqualTo(requestId);
    }

    @Test
    void aMessageWithNothingToMaskIsUnchanged() {
        String message = "The specified key does not exist.";

        assertThat(OwnerAccountMask.mask(message)).isEqualTo(message);
        assertThat(OwnerAccountMask.mask(null)).isNull();
    }

    @Test
    void anAssumedRoleWithoutASessionGainsNoSegment() {
        assertThat(OwnerAccountMask.mask("arn:aws:sts::123456789012:assumed-role/uploader is not authorized"))
                .isEqualTo("arn:aws:sts::***:assumed-role/*** is not authorized");
    }

    /** An explicit deny from a service control policy names the owner's organization and policy. */
    @Test
    void anOrganizationsPolicyLosesTheOrganizationAndPolicyIds() {
        assertThat(OwnerAccountMask.mask("User: arn:aws:iam::123456789012:user/app is not authorized to perform: "
                        + "s3:GetObject with an explicit deny in a service control policy: "
                        + "arn:aws:organizations::111122223333:policy/o-a1b2c3d4e5/service_control_policy/p-abcd1234"))
                .isEqualTo("User: arn:aws:iam::***:user/*** is not authorized to perform: s3:GetObject with an "
                        + "explicit deny in a service control policy: arn:aws:organizations::***:policy/***/***/***");
    }

    @Test
    void anObjectKeyWithTwelveDigitsInsideAnS3ArnStaysReadable() {
        String message = "not authorized to perform: s3:GetObject on resource: "
                + "\"arn:aws:s3:::invoices/202611190930.pdf\" because no identity-based policy allows it";

        assertThat(OwnerAccountMask.mask(message)).isEqualTo(message);
    }

    @Test
    void anAccessPointNamedAfterTheAccountLosesItInTheArnAndTheHost() {
        assertThat(OwnerAccountMask.mask(
                        "on resource: arn:aws:s3:us-east-1:123456789012:accesspoint/my-ap-123456789012 "
                                + "via my-ap-123456789012.s3-accesspoint.us-east-1.amazonaws.com"))
                .isEqualTo("on resource: arn:aws:s3:us-east-1:***:accesspoint/my-ap-*** "
                        + "via my-ap-***.s3-accesspoint.us-east-1.amazonaws.com");
    }

    @Test
    void anArnInAnotherCaseIsMaskedTheSameWay() {
        assertThat(OwnerAccountMask.mask("User: ARN:AWS:IAM::123456789012:user/Bob is not authorized"))
                .isEqualTo("User: ARN:AWS:IAM::***:user/*** is not authorized");
    }

    @Test
    void aNameTheStorageGaveIsMaskedAsAWordAndTheLongestFirst() {
        List<String> names = List.of("acme", "acme.blob.core.windows.net");

        assertThat(OwnerAccountMask.mask("ACME at https://acme.blob.core.windows.net/docs refused", names))
                .isEqualTo("*** at https://***/docs refused");
        assertThat(OwnerAccountMask.mask("The blob acmeplan.txt is leased", names))
                .isEqualTo("The blob acmeplan.txt is leased");
    }
}
