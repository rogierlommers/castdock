# Security policy

CastDock fetches untrusted feeds, artwork, and audio metadata, and it can hold login credentials and sessions. Security reports are welcome.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting instead: open the repository's **Security** tab and choose **Report a vulnerability**.

Include the CastDock version or commit, how it is deployed, the steps to reproduce, and the impact you expect. You will get an acknowledgement as soon as possible, and fixes are released from `main`.

## Supported versions

Only the latest `main` build (`rogierlommers/castdock:latest`) receives security fixes.

## Scope

Examples of issues that are in scope:

- Requests from the feed fetcher to private, loopback, or link-local addresses despite `CASTDOCK_ALLOW_PRIVATE_FEEDS=false`
- Script execution through feed content, show notes, chapter titles, or links
- Authentication or session bypass when credentials are configured
- Cross-site write requests accepted by the API
- Requests answered for a host name that is neither local nor listed in `CASTDOCK_ALLOWED_HOSTS` while the host check is on
- Credentials or session secrets appearing in logs, the System page, or API responses

Running CastDock without credentials on an untrusted network is documented as unsafe and is not a vulnerability by itself.
