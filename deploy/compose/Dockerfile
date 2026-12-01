FROM node:24-alpine AS web-build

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

FROM golang:1.27-alpine AS build

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=web-build /src/web/dist ./web/dist
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/castdock ./cmd/castdock

FROM alpine:3.24

RUN apk add --no-cache ca-certificates tzdata \
    && addgroup -S castdock \
    && adduser -S -G castdock castdock \
    && mkdir -p /data \
    && chown castdock:castdock /data
COPY --from=build /out/castdock /usr/local/bin/castdock

USER castdock
EXPOSE 8080
VOLUME ["/data"]
ENTRYPOINT ["/usr/local/bin/castdock"]
