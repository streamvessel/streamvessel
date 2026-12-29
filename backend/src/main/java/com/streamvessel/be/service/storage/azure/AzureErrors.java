package com.streamvessel.be.service.storage.azure;

import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.V2StorageGateway;
import java.io.IOException;
import java.net.SocketTimeoutException;
import org.apache.http.conn.ConnectTimeoutException;

/** The codes that services and clients act on become S3's; every other keeps Azure's name. */
final class AzureErrors {

    static final String NO_SUCH_VERSION = "NoSuchVersion";

    private AzureErrors() {}

    static StorageException refused(int status, String code, String message) {
        String text = message == null || message.isBlank() ? "Azure answered HTTP " + status : message;
        // Azure appends request ids and times on lines of their own.
        String firstLine = text.lines().findFirst().orElse(text);
        String azure = code == null ? "" : " (" + code + ")";
        return StorageException.service(
                s3CodeOf(status, code), status, firstLine + azure, firstLine + azure, null, null);
    }

    static StorageException noAnswer(IOException e) {
        IOException cause = e;
        if (e instanceof ConnectTimeoutException) {
            // Apache's own type is no SocketTimeoutException, which is what the causes are read by.
            cause = new SocketTimeoutException(e.getMessage());
        }
        return StorageException.client(V2StorageGateway.clientCauseOf(cause), cause.getMessage(), cause);
    }

    static StorageException notImplemented(String what) {
        return saying("NotImplemented", 501, what);
    }

    static StorageException notAddressable(String name) {
        String message = "“" + name + "” cannot be reached: something in its path is named “.” or “..”.";
        return saying("InvalidBlobName", 400, message);
    }

    static StorageException noSuchKey(String key) {
        return StorageException.service("NoSuchKey", 404, "There is no blob named " + key, null);
    }

    static StorageException noSuchVersion(String key) {
        return saying(NO_SUCH_VERSION, 404, "There is no such version of " + key);
    }

    /** A refusal of our own, worded for the person who asked. */
    static StorageException saying(String code, int status, String message) {
        return StorageException.service(code, status, message, message, null, null);
    }

    private static String s3CodeOf(int status, String code) {
        if (code == null) {
            return null;
        }
        return switch (code) {
            case "ContainerNotFound" -> "NoSuchBucket";
            case "BlobNotFound" -> "NoSuchKey";
            case "ContainerAlreadyExists" -> "BucketAlreadyOwnedByYou";
            case "ContainerBeingDeleted" -> "OperationAborted";
            case "ConditionNotMet", "SourceConditionNotMet", "TargetConditionNotMet", "BlobAlreadyExists" ->
                "PreconditionFailed";
            case "AuthenticationFailed" -> "SignatureDoesNotMatch";
            case "AuthorizationFailure",
                    "AuthorizationPermissionMismatch",
                    "AuthorizationResourceTypeMismatch",
                    "AuthorizationServiceMismatch",
                    "AuthorizationSourceIPMismatch",
                    "AuthorizationProtocolMismatch",
                    "InsufficientAccountPermissions",
                    "UnauthorizedBlobOverwrite" -> "AccessDenied";
            case "InvalidBlockList", "InvalidBlockId", "InvalidBlobOrBlock" -> "InvalidPart";
            case "ServerBusy" -> status == 503 ? "SlowDown" : code;
            case "FeatureNotSupportedByStorageAccount" -> "NotImplemented";
            default -> code;
        };
    }
}
