# Docker Compose deployment

From the repository root:

```sh
cp .env.example .env
docker compose --env-file .env -f deploy/compose/compose.yaml up --build
```

The service is published on all host interfaces and is available locally at `http://localhost:8080`, so by default it is also reachable from the LAN, and Docker-published ports are not covered by most host firewalls. Set `CASTDOCK_BIND_ADDRESS=127.0.0.1` in `.env` to publish it to this machine only, and `CASTDOCK_PORT` to publish a different host port. Authentication is optional; when it is disabled, restrict the binding that way or protect the service with trusted network controls. Without authentication CastDock answers only to IP addresses and local names (`localhost`, single-label names, `.local`, `.home.arpa`, `.internal`); if you open it through any other name, list that name in `CASTDOCK_ALLOWED_HOSTS`. When enabling authentication, set both credential variables and a stable `CASTDOCK_SESSION_SECRET` containing at least 32 random bytes, and still prefer HTTPS through a trusted reverse proxy or private overlay.

The container runs as a non-root user without Linux capabilities, cannot gain privileges, and has a read-only root filesystem: it writes only to the data directory and to an in-memory `/tmp`.

The image carries its own health check (`HEALTHCHECK` in the Dockerfile), so it applies under Compose, `docker run` and any other deployment of the image: every 30 seconds it requests `/healthz` over loopback inside the container, on the port of `CASTDOCK_LISTEN_ADDR`. That route answers `200` only while the database responds and needs no sign-in. After three failed checks in a row Docker reports the container as `unhealthy`; Docker does not restart it for that by itself. Override the timing with a `healthcheck:` block in your own Compose file, or turn it off there with `disable: true`.

Runtime data is bind-mounted from `./data` by default. Override the host path with `CASTDOCK_DATA_DIR`; the application database path inside the container remains controlled by `CASTDOCK_DATABASE_PATH`.

The image's application version (shown on the System page and in the directory User-Agent) comes from the `CASTDOCK_VERSION` build argument; published images carry their `1.0.<run number>` tag. A local `--build` without it reports `development`; to stamp one, run `docker build --build-arg CASTDOCK_VERSION=1.0.0-local -f deploy/compose/Dockerfile .` from the repository root.

Compose intentionally sets the in-container application values `CASTDOCK_LISTEN_ADDR=:8080` and `CASTDOCK_DATABASE_PATH=/data/castdock.db`; the published host port and the data bind mount are the deployment boundary, and that port is reachable from the LAN unless you restrict its binding with `CASTDOCK_BIND_ADDRESS` as described above. The local-development values for those variables in `.env` are therefore not passed into the container.

## Backup and restore

Stop CastDock before copying the SQLite files so the database, WAL, and shared-memory files remain consistent:

```sh
docker compose --env-file .env -f deploy/compose/compose.yaml down
cp -a data "data.backup-$(date +%Y%m%d-%H%M%S)"
docker compose --env-file .env -f deploy/compose/compose.yaml up -d
```

To restore, stop CastDock, move the current `data` directory aside, copy the selected backup to `data`, and start the service. CastDock does not download media in the server deployment, so the SQLite directory is the complete application state. Restore the matching `CASTDOCK_SESSION_SECRET` to preserve unexpired login sessions; starting with a new secret safely invalidates every restored session.
