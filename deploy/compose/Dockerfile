# Base images are pinned by digest (the multi-platform index), so a build uses
# exactly these images until Dependabot proposes newer ones.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS web-build

WORKDIR /src
COPY clients/web/package.json clients/web/package-lock.json clients/web/
RUN npm ci --prefix clients/web
COPY clients/web/index.html clients/web/tsconfig.json clients/web/vite.config.ts clients/web/
COPY clients/web/public clients/web/public
COPY clients/web/scripts clients/web/scripts
COPY clients/web/src clients/web/src
COPY api api
RUN npm --prefix clients/web run check:api \
    && npm --prefix clients/web run build

FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=web-build /src/web/dist ./web/dist
# Release builds pass the image tag (CI: 1.0.<run number>); without it the app reports "development".
ARG CASTDOCK_VERSION=
RUN CGO_ENABLED=0 go build -trimpath \
    -ldflags="-s -w -X github.com/rlommers/castdock/internal/version.stamped=${CASTDOCK_VERSION}" \
    -o /out/castdock ./cmd/castdock

FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e

RUN apk add --no-cache ca-certificates tzdata \
    && addgroup -S castdock \
    && adduser -S -G castdock castdock \
    && mkdir -p /data \
    && chown castdock:castdock /data
COPY --from=build /out/castdock /usr/local/bin/castdock

USER castdock
EXPOSE 8080
VOLUME ["/data"]
# /healthz answers 200 only while the database responds, and needs no sign-in.
# The probe asks over loopback on the port of CASTDOCK_LISTEN_ADDR (8080 when
# unset), so it also works when nothing is published and with a custom port.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD addr="${CASTDOCK_LISTEN_ADDR:-:8080}"; wget -q -O /dev/null "http://127.0.0.1:${addr##*:}/healthz" || exit 1
ENTRYPOINT ["/usr/local/bin/castdock"]
