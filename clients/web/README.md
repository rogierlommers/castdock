# CastDock web client

This directory contains the React and TypeScript single-page application. Vite
builds it into `../../web/dist`, where the Go service embeds it in the CastDock
binary. Production does not run Node or a separate frontend service.

## Requirements

- Node.js 22.22 or newer; CI and container builds use Node.js 24
- A CastDock backend on `http://127.0.0.1:8080` for local API access

## Development

```sh
npm ci
npm run dev
```

Open the Vite URL shown in the terminal. The development server proxies
`/api`, `/healthz`, and `/swagger` to the Go backend so cookies and browser
write-origin checks use same-origin requests.

## Checks and production build

```sh
npm run check:api
npm run check
npm run test
npx playwright install chromium
npm run test:browser
npm run build
```

`check:api` verifies that `src/api/generated.ts` matches
[`api/openapi.yaml`](../../api/openapi.yaml). Run `npm run generate:api` after
an intentional API contract change. The generated production bundle under
`web/dist` must not be committed.

The minimal `go.mod` in this directory is a module boundary, not a web-client
Go dependency. It prevents root commands such as `go test ./...` from walking
frontend source and `node_modules`, where npm packages may contain unrelated Go
code. npm, Vite, and the production Node build do not consume this file.
