# AWS Assume Role Setup Guide

This guide explains how to configure AWS IAM for cross-account S3 access using the Assume Role feature in Stream Vessel.

## Quick Reference

If you're familiar with AWS IAM, here's what you need:

- **Target account:** Create an IAM role with S3 permissions and a trust policy that allows your source IAM user to assume it
- **Source account:** Ensure your IAM user has the `sts:AssumeRole` permission for the target role's ARN
- **Optional:** Add an External ID condition to the trust policy for extra security
- **In Stream Vessel:** Turn on "Assume Role" under the connection's advanced options, enter the Role ARN and (optionally) External ID

---

## Step-by-Step Walkthrough

### Prerequisites

- An AWS account (the **source account**) with an IAM user that has access keys (this is what you enter in Stream Vessel)
- A second AWS account (the **target account**) that contains the S3 buckets you want to access
- AWS Management Console access to both accounts

### Step 1: Create an IAM Role in the Target Account

1. Sign in to the **target account's** AWS Management Console
2. Go to **IAM** > **Roles** > **Create role**
3. Select **AWS account** as the trusted entity type
4. Choose **Another AWS account** and enter the **source account's** 12-digit Account ID
5. (Optional) Check **Require external ID** and enter a unique string — you'll need this value when configuring Stream Vessel
6. Click **Next** to proceed to permissions

### Step 2: Attach S3 Permissions to the Role

Attach a policy that grants the S3 access you need. Common options:

| Policy | Access Level |
|--------|-------------|
| `AmazonS3ReadOnlyAccess` | Read-only access to all S3 buckets |
| `AmazonS3FullAccess` | Full read/write access to all S3 buckets |
| Custom policy | Fine-grained access to specific buckets/prefixes |

**Example custom policy** (read-only access to a specific bucket):

```json
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Effect": "Allow",
            "Action": [
                "s3:GetObject",
                "s3:ListBucket",
                "s3:GetBucketLocation"
            ],
            "Resource": [
                "arn:aws:s3:::your-bucket-name",
                "arn:aws:s3:::your-bucket-name/*"
            ]
        }
    ]
}
```

If you save the connection in your Stream Vessel account and keep **Automatically apply CORS rules** on, the role also needs `s3:GetBucketCORS` and `s3:PutBucketCORS` on its buckets. Neither `AmazonS3ReadOnlyAccess` nor the example above allows `s3:PutBucketCORS`: add it, or turn that option off and set the bucket's CORS rules yourself.

Click **Next**, give the role a descriptive name (e.g., `StreamVessel-S3-CrossAccount`) and click **Create role**.

### Step 3: Verify the Trust Policy

After creating the role, verify its trust policy. Go to the role's **Trust relationships** tab (**Edit trust policy** changes it). It should look like:

```json
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Effect": "Allow",
            "Principal": {
                "AWS": "arn:aws:iam::SOURCE_ACCOUNT_ID:root"
            },
            "Action": "sts:AssumeRole",
            "Condition": {}
        }
    ]
}
```

**With External ID** (recommended for added security):

```json
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Effect": "Allow",
            "Principal": {
                "AWS": "arn:aws:iam::SOURCE_ACCOUNT_ID:root"
            },
            "Action": "sts:AssumeRole",
            "Condition": {
                "StringEquals": {
                    "sts:ExternalId": "YOUR_EXTERNAL_ID"
                }
            }
        }
    ]
}
```

For tighter security, replace the `:root` ARN with the specific IAM user's ARN:
`arn:aws:iam::SOURCE_ACCOUNT_ID:user/YOUR_IAM_USERNAME`

### Step 4: Grant sts:AssumeRole to the Source IAM User

In the **source account**, the IAM user needs permission to call `sts:AssumeRole`. Open the user in **IAM** > **Users**, choose **Add permissions** > **Create inline policy**, and use this JSON (a managed policy works too):

```json
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Effect": "Allow",
            "Action": "sts:AssumeRole",
            "Resource": "arn:aws:iam::TARGET_ACCOUNT_ID:role/StreamVessel-S3-CrossAccount"
        }
    ]
}
```

Replace `TARGET_ACCOUNT_ID` with the target account's 12-digit ID and `StreamVessel-S3-CrossAccount` with your role name.

### Step 5: Configure Stream Vessel

1. Open Stream Vessel, create or edit an S3 connection and choose **AWS**
2. Enter your **source account** IAM user's **Access key** and **Secret key**
3. Click **Show advanced options**. Leave **Service endpoint** empty unless you use a special one, such as FIPS or a VPC endpoint
4. Turn on **Assume Role**
5. Enter the **Role ARN**, shown on the role's page in IAM (e.g., `arn:aws:iam::123456789012:role/StreamVessel-S3-CrossAccount`)
6. If you set an External ID in Step 1, enter it in the **External ID** field
7. If the role can only access specific buckets, as in the example policy in Step 2, enter one in **Bucket / path**
8. Click **Test Connection** to verify everything works

### What is an External ID?

An External ID is an optional security measure that prevents the **confused deputy problem** — a scenario where a malicious third party could trick a service you trust into using your role on their behalf.

**When to use it:**
- Always recommended when granting cross-account access to third-party tools
- Required if the role's trust policy includes an `sts:ExternalId` condition

**How it works:**
- You choose a unique string (2 to 1224 letters, digits or `+ = , . @ : / - _`) and add it to both the role's trust policy and Stream Vessel's connection settings
- AWS does not treat it as a secret: anyone who can view the role can see it, so don't reuse a password
- When Stream Vessel assumes the role, AWS verifies the External ID matches — if it doesn't, the request is denied

## Troubleshooting

| Error | Cause | Fix |
|-------|-------|-----|
| "Access key is invalid" or "Secret key is invalid" | The access key or secret key is wrong | Verify your IAM user credentials in the source account |
| "Cannot assume this role" | Trust policy doesn't allow your user, the user lacks `sts:AssumeRole` permission, or the External ID doesn't match | Check Steps 3 and 4, and that the **External ID** is the same in both places |
| "Use the role's full ARN" | Role ARN doesn't match expected pattern | Verify the ARN format: `arn:aws:iam::ACCOUNT_ID:role/ROLE_NAME` |
| "Role assumed successfully, but it lacks S3 permissions" or "These keys were refused when listing buckets" | The role has no S3 access, or its policy doesn't allow listing all buckets (`s3:ListAllMyBuckets`) | Check Step 2 — attach an S3 policy to the role. If it covers specific buckets only, enter one in **Bucket / path** |
| "STS is not enabled in this region" | Regional STS endpoint is disabled | Activate the region under **IAM** > **Account settings** > **Security Token Service (STS)**, or leave **STS endpoint** empty to use the global one |
| Connection works but some buckets can't be opened | Role policy restricts to specific buckets | Update the role's S3 policy to include those buckets |
| Only buckets in an opt-in region (e.g., Cape Town or Hong Kong) can't be opened | By default, credentials from the global STS endpoint don't work in opt-in regions | Set **STS endpoint** to a regional one, e.g., `sts.eu-west-1.amazonaws.com` |
