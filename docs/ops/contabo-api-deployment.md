# Contabo API deployment

The API is moving off `vnic1` (OCI always-free, 956 MB RAM), after an on-host
image build hung that box hard enough to need a console reboot for the second
time (`oci-api-deployment.md`). The API keeps no state on its host: Postgres is
Supabase and Redis is Upstash, so moving it means moving one container and its
env file.

**Status 2026-12-15: half done.** The VM has the stack files, the builder and
the image `ateva-api:f932ef4` (tagged `current`; PR #185's API code). `/opt/ateva/.env.production`
does not exist yet and the stack has never been started, so `vnic1` still
serves all traffic. Finish with the cutover below; the full launch order is in
`waitlist-launch.md`.

## Cutover from vnic1

1. Copy the env file: `scp ubuntu@vnic1:/home/ubuntu/promptpay/.env.production .`
   (or rebuild it from the secret store), then
   `scp .env.production contabo:/opt/ateva/ && ssh contabo chmod 600 /opt/ateva/.env.production`.
   Delete the local copy.
2. In it, change only `API_BASE_URL`, to
   `https://ateva-api.169-58-38-226.sslip.io`. Leave `ATEVA_ENVIRONMENT_KIND`
   and `ATEVA_ENVIRONMENT_ID` (`staging` / `staging-oci`) as they are: the
   database is stamped with them and the API refuses to start on a mismatch
   (`oci-api-deployment.md`). Keep `WEB_BASE_URL` on the web origin.
3. If API code changed after `f932ef4`, rebuild the image (Release, below). Then
   `cd /opt/ateva && docker compose up -d`. The entrypoint applies migrations to
   the shared Supabase database. Every pending migration is additive, so
   `vnic1`'s older API keeps working against it.
4. Check `curl -s https://ateva-api.169-58-38-226.sslip.io/api/v1/health`
   reports `database: connected`.
5. Point the web at it (`waitlist-launch.md`), then stop the API on `vnic1`
   (`docker compose stop api` there). Two APIs on one database both run the
   crons (email queue, webhook reclaim, reconciliation); do not leave both up.

|            |                                                                          |
| ---------- | ------------------------------------------------------------------------ |
| Host       | Contabo VM, Ubuntu 24.04, 6 vCPU, 11 GB RAM (shared with other projects) |
| SSH        | `ssh contabo` (see `~/.ssh/config`)                                      |
| Public URL | `https://ateva-api.169-58-38-226.sslip.io` until the domain lands        |
| Stack      | `/opt/ateva/docker-compose.yml` (project `ateva`): `api` + `caddy`       |
| Env        | `/opt/ateva/.env.production`, mode 600                                   |
| Image      | `ateva-api:<short sha>`, run as `ateva-api:current`                      |

## Limits, because the VM is shared

The API container is capped at 1.5 GB RAM and 2 CPUs, Caddy at 256 MB and half
a CPU. Builds run in a separate BuildKit builder, `ateva-limited`, capped at
4 GB and 2 CPUs. Never build with the default builder on this VM: an uncapped
build competes with every other project here, which is how `vnic1` died.

## Release

```bash
# on this repo's machine
git archive --format=tar.gz -o /tmp/src.tgz <sha>
scp /tmp/src.tgz contabo:/root/
# on the VM
mkdir -p /opt/ateva/src-<sha> && tar -xzf /root/src.tgz -C /opt/ateva/src-<sha>
cd /opt/ateva/src-<sha>
nice -n 10 docker buildx build --builder ateva-limited --load \
  --build-arg BUILD_SCOPE=api \
  --build-arg NODE_OPTIONS=--max-old-space-size=2048 \
  --build-arg JWT_PUBLIC_KEY="$(cat /opt/ateva/jwt_pub.pem)" \
  --target api -t ateva-api:<sha> -f Dockerfile .
docker tag ateva-api:current ateva-api:previous   # rollback point
docker tag ateva-api:<sha> ateva-api:current
cd /opt/ateva && docker compose up -d api
curl -s https://ateva-api.169-58-38-226.sslip.io/api/v1/health
```

A build takes about 6 minutes. Migrations run in the container entrypoint
(`prisma migrate deploy`) before the API starts.

Rollback: `docker tag ateva-api:previous ateva-api:current && docker compose up -d api`.

## HTTPS without a domain

Caddy gets a Let's Encrypt certificate for the sslip.io name, which resolves to
the VM's IP, using the TLS-ALPN challenge on port 443. Port 80 is not published.
When the domain exists, point `api.<domain>` at the VM (or a Cloudflare Tunnel),
change the Caddyfile host, and update `API_BASE_URL` on the API, the Worker's
`API_INTERNAL_URL` secret, and Vercel's API URL.
