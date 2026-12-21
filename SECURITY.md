# Reporting a vulnerability

Use **Report a vulnerability** in the repository's Security tab when available. Otherwise contact a maintainer privately or open an issue asking only for a secure contact. Keep details out of public issues.

Include the version, browser, impact and a minimal reproduction with synthetic data. Remove tokens, provider credentials, personal locations and private tile URLs from reports.

Maintainers can run `bash .github/check-settings.sh` with GitHub CLI and jq to check dependency alerts, private reporting and protection of the main branch.
