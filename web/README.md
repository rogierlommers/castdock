# Embedded web bundle

The Go `web` package embeds the production React bundle from `web/dist`. The
bundle is generated from [`clients/web`](../clients/web) and is intentionally
ignored by Git.

Build it before compiling or testing Go code from a clean checkout:

```sh
npm ci --prefix clients/web
npm --prefix clients/web run build
go test ./...
```

`web/embed.go` embeds the whole `dist` directory. A missing bundle therefore
fails the Go build, and server startup also rejects a missing or empty
`dist/index.html`. Do not add hand-written presentation files here.
