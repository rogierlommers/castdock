# Contributing to CastDock

Thanks for your interest. CastDock is a small, [opinionated](README.md#opinionated-by-design) project for single-user self-hosting, so please open an issue to discuss larger features before you start on a pull request.

## Getting started

You need Go 1.27 or newer and Node.js 22.22 or newer (Node.js 24 is the CI baseline). Xcode is only needed for the iOS and macOS clients.

```sh
cp .env.example .env
./run.sh
```

This builds the web client, embeds it, and starts the service on <http://localhost:8080>. For frontend work, run `npm --prefix clients/web run dev` next to a backend on `127.0.0.1:8080`.

## Before opening a pull request

Run the same checks as CI, in this order:

```sh
npm ci --prefix clients/web
npm --prefix clients/web run check:api
npm --prefix clients/web run check
npm --prefix clients/web run test
npm --prefix clients/web run test:browser
npm --prefix clients/web run build
gofmt -w cmd internal migrations web/embed.go
go vet ./...
go test ./...
go test -race ./...
```

For iOS or macOS changes, also build and test with the `xcodebuild` and `swift test` commands in [AGENTS.md](AGENTS.md#commands). Both apps share the Swift package in `clients/apple/CastDockKit`, so a change there needs its tests run and both apps built.

## Project rules

[AGENTS.md](AGENTS.md) describes the package boundaries and the behaviour that must be preserved. The ones contributors run into most:

- Domain rules live in `internal/podcast` and `internal/playback`, not in HTTP handlers or clients.
- Never edit an applied migration in `migrations/`; add a new one.
- Update `api/openapi.yaml` with every API change, then run `npm --prefix clients/web run generate:api`.
- New settings are environment variables only; add them to `internal/config`, `.env.example`, `README.md`, and Compose together.
- Feed, artwork, show-note, and enclosure data is untrusted: keep the size limits, timeouts, private-network checks, and HTML sanitization.

## Commits and pull requests

- Branch from `main` and keep each pull request focused on one change.
- Use [Conventional Commit](https://www.conventionalcommits.org/) prefixes such as `feat(web):`, `fix(ios):`, or `docs:`.
- Describe what changed, why, and how you verified it. Add screenshots for visible changes.
- Add or update tests with behaviour changes.

By contributing you agree that your work is licensed under the [MIT License](LICENSE).
