// Tooltip copy for both connection forms. The CSS sets `white-space: pre-line`, so the raw
// newlines are load-bearing. Mirrors the grammar `bucketPathValidator` enforces
// (sv/common/validators/validators.ts).
export const BUCKET_PATH_RULES = `Bucket name
• 3–63 lowercase characters
• letters, digits, dot, dash
• not an IP address
• cannot contain ".."

Path (optional)
• any characters except "\\" or null
• folders end with /`;
