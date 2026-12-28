package com.streamvessel.be.service.storage;

/** An AWS refusal naming the owner's account, as a recipient would see it masked. */
public final class OwnerAccountRefusals {

    public static final String ARN_REFUSAL =
            "User: arn:aws:iam::123456789012:user/streamvessel-app is not authorized to perform: s3:GetObject";

    public static final String MASKED_REFUSAL =
            "User: arn:aws:iam::***:user/*** is not authorized to perform: s3:GetObject";

    private OwnerAccountRefusals() {}

    /** The 403 AWS answers with {@link #ARN_REFUSAL}, the SDK's suffix on the message as in production. */
    public static StorageException refusal() {
        return StorageException.service(
                "AccessDenied", 403, ARN_REFUSAL + " (Service: S3, Status Code: 403)", ARN_REFUSAL, null, null);
    }
}
