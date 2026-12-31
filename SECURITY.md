# Security

## Reporting a problem

Please report it privately, not in a public issue: on GitHub, open the repository's **Security** tab and choose
**Report a vulnerability**. Say what you did, what happened and which version or commit you used. Leave out real keys
and personal data.

This is a project with one maintainer, so there is no guaranteed response time. Fixes go to the latest release.

## Before you run it

- The gateway listens on `127.0.0.1` by default. Without tenant keys, anyone who can reach it can spend your
  provider budget; the gateway refuses to listen beyond this machine with keys off.
- The operator console has no sign-in. Keep it on `127.0.0.1`.
- `docker-compose.yml` is for development: Postgres and Valkey have no passwords and listen on loopback only.
- Redaction covers the listed forms of personal data, not every possible one.

The known limits are in [`docs/limitations.md`](docs/limitations.md), and the security decisions in
[ADR 0006](docs/decisions/0006-security.md).
