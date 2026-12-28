How it should work:

Form field name: `serviceEndpoint`

Allowed values:
- FQDN (fully qualified domain name) (like s3.example.com)
- FQDN with protocol (like http://s3.example.com or https::/s3.example.com)
- FQDN with port (like s3.example.com:443 or s3.example.com:80)
- FQDN with port and protocol (like http://s3.example.com:80 or http://s3.example.com:443)
- The same combinations as above, but with IP4 address or IP6 address instead of FQDN
- Protocols allowed: `http` or `https`

We need to show separate errors in the following cases:
- if FQDN is not valid
- if port is not valid
- if port is not valid
- if protocol is not valid
- if IP4 address is not valid
- if IP6 address is not valid

How to test local connection:
- list buckets - if buckets were successfully listed, all good. If not - show error
- if buckets were specified, try to list bucket
