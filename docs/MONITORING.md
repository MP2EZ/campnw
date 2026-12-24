# Monitoring (v1.47)

How we know campable.co is up and its features work. Five layers, each
answering a different question — none replaces the others.

| Layer | Question | Cadence | Where |
|-------|----------|---------|-------|
| **UptimeRobot** | Is it down *right now*? | every 5 min | external service (you set up) |
| **Prod monitor** | Do the *features* work on prod? | daily | `.github/workflows/prod-monitor.yml` |
| **Dependency sweep** | *Which dependency* is broken? | on demand / daily | `python -m pnw_campsites doctor` |
| **Release gate** | Is the *next release* safe? | nightly / per-PR | `.github/workflows/playwright.yml` (staging) |
| **PostHog** | What broke for a *real user*? | passive | PostHog error tracking |

**Why not just PostHog?** PostHog is *passive* — it only captures an error once
a real user trips it. If the site dies at 3am, PostHog stays quiet until someone
shows up and gets hurt. The first two layers are *active / synthetic*: a robot
drives the live site on a schedule so we hear about breakage first.

**Why not just the existing nightly?** `playwright.yml` is a release *gate* — it
deploys `dev` HEAD to **staging** and tests that before promotion. It never
touches production, so a Fly outage, expired TLS cert, or Supabase incident on
the *live* site is invisible to it.

---

## Layer 1 — UptimeRobot (you set up, ~5 min)

Fast "is it down" detection on the real `/healthz` endpoint (added in v1.47 —
pings SQLite, returns `{"status":"ok","db":true,"version":"..."}`, or **503**
when the DB is unreachable).

1. Create a free account at <https://uptimerobot.com>.
2. **Add New Monitor**:
   - Type: **HTTP(s)**
   - URL: `https://campable.co/healthz`
   - Interval: **5 minutes**
   - **Keyword monitoring**: alert if the response does **not** contain
     `"status":"ok"`. This way a 503 (DB degraded) *or* a missing keyword both
     trigger — not just a hard connection failure.
3. **Alert contact**: add your Outlook address (`…@palouselabs.com`). UptimeRobot
   emails on down + recovery.

> Note: `/healthz` ships with v1.47. Until that release reaches prod, point the
> monitor at `https://campable.co/` (plain reachability) and switch to
> `/healthz` once deployed.

---

## Layer 2 — Daily prod monitor (built in, `.github/workflows/prod-monitor.yml`)

Runs daily at **15:00 UTC** (and on demand via *Actions → Prod Monitor → Run
workflow*). It checks, against live `https://campable.co`:

1. `/healthz` returns `"status":"ok"` (app + DB).
2. `/api/search` returns a well-shaped response (DB + provider pipeline).
3. `e2e/tests/prod-smoke.spec.ts` — a **read-only, anonymous** Playwright smoke:
   homepage renders, search API works, pricing page renders, SEO state index
   renders.

It is **strictly non-mutating** — no signup, no Stripe, no writes — so it is
safe to point at production. (The four flows in `e2e/tests/` *do* mutate state
and run only against staging.)

On failure it: uploads the Playwright report, **emails you via Resend**, and
**opens a GitHub issue** labelled `prod-down`.

### Required repo configuration

Set under *Settings → Secrets and variables → Actions*:

| Kind | Name | Value |
|------|------|-------|
| **Secret** | `RESEND_API_KEY` | your Resend API key |
| Variable | `ALERT_EMAIL_TO` | your Outlook address, e.g. `you@palouselabs.com` |
| Variable | `ALERT_EMAIL_FROM` | *(optional)* sender, default `Campable Monitor <alerts@campable.co>` — the domain must be verified in Resend |

If `RESEND_API_KEY` / `ALERT_EMAIL_TO` are unset, the email step is skipped with
a warning and the GitHub issue still fires (so you're never silently blind).

> The `ALERT_EMAIL_FROM` domain must be verified in Resend. If `campable.co`
> isn't verified there yet, either verify it or set `ALERT_EMAIL_FROM` to a
> domain that is.

---

## Layer 2b — Dependency sweep (`python -m pnw_campsites doctor`)

The other layers are **black-box**: they drive the real user path, which gives
the highest-fidelity signal and the lowest-resolution diagnosis. When the daily
monitor goes red it tells you *search broke*, not *ReserveAmerica is 403ing*.

`doctor` is the **white-box** counterpart: one cheap, read-only live call per
dependency, run concurrently, reported as a table.

```
$ .venv/bin/python3 -m pnw_campsites doctor

  DATA      registry.db           ok       243ms  1,368 campgrounds (CA:335, OR:302, ID:219)
  DATA      WA site metadata      ok        12ms  75 WA parks seeded (7,000 sites)
  DATA      watch.db              ok       243ms  10 active watch(es)
  PROVIDER  rec.gov RIDB          ok     1,991ms  191 WA facilities indexed
  PROVIDER  rec.gov availability  ok       299ms  151 sites for Oct 2026
  PROVIDER  GoingToCamp (WA)      ok     1,650ms  75 WA parks; 46 sites at park -2147483617
  PROVIDER  ReserveAmerica (OR)   FAIL     502ms  WAFBlockedError: WAF blocked the request
  ENRICH    Visual Crossing       ok       561ms  Jul 15 normals 69.7/43.3°F
  ENRICH    Mapbox                ok       240ms  Seattle→Paradise 153 min / 107.5 mi
  ENRICH    Nominatim             ok       576ms  geocoded to 47.597,-120.661
  PLATFORM  Supabase auth         ok       293ms  1 JWKS signing key(s)
  PLATFORM  Stripe                ok       377ms  live mode, $5.00/month price active
  PLATFORM  PostHog               ok       708ms  eu.i.posthog.com accepted project token
  NOTIFY    ntfy                  ok       360ms  ntfy.sh healthy
  NOTIFY    Pushover              skip            not configured (PUSHOVER_API_TOKEN, ...)
  NOTIFY    APNs                  skip            not configured (APNS_KEY_P8_B64, ...)
  LLM       Anthropic             ok       320ms  key valid, 1 model(s) listed

  14 ok · 1 fail · 1 skip
```

### Flags

| Flag | Effect |
|------|--------|
| `--json` | Machine-readable envelope, for CI |
| `--only data,provider,...` | Restrict to categories: `data`, `provider`, `enrich`, `platform`, `notify`, `llm` |
| `--timeout 20` | Per-check timeout in seconds |
| `--strict` | Exit non-zero on `slow` too, not just `fail` |

Exit code is `0` when healthy, `1` when anything failed — so it drops into any
shell or CI step directly.

### Status semantics

- **ok** — succeeded within the check's latency threshold.
- **slow** — succeeded, but slow enough to degrade a real search. Non-fatal by
  default; `--strict` promotes it to a failure.
- **fail** — errored, timed out, or returned something unusable.
- **skip** — the credentials aren't configured here. **Not** a failure: an
  unconfigured optional integration is not an outage, and rendering it red is
  how you train yourself to ignore red.

`APNs` only parses the .p8 key and signs a JWT; it never calls Apple. Each
doctor run is a new process, so a network probe would mint a new provider
token per run, and Apple throttles those (`TooManyProviderTokenUpdates`). A
revoked or wrong key shows up as `notification_log` rows with channel `apns`
and status `failed`, and as an `APNs rejected our credentials` error in
`fly logs`.

`WA site metadata` fails when an enabled WA park has no rows in
`wa_state_sites`, so its windows show raw resource ids and unknown site fit.
Prod can't reach GoingToCamp, so re-seed from a laptop
(`scripts/seed_wa_state_metadata.py --only-missing`) and ship the regenerated
`registry/fixtures/wa_state_sites.json`. The next boot imports it.

`availability history` fails when Kalaloch's `availability_daily` rows haven't
been updated for a day, which means the history poller
(`monitor/history.py`, every 15 minutes) has stopped. Booking tips are built
from that history. It runs only on a deployed server (needs `FLY_APP_NAME`) and
skips where `HISTORY_POLLER=0` (staging). Prod's history once stopped unnoticed
from 2026-07-31 to November.

### Where to run it

| From | Command | Sees |
|------|---------|------|
| Laptop | `.venv/bin/python3 -m pnw_campsites doctor` | Your `.env`, your IP |
| Browser | `GET /api/admin/health/deep` (admin session) | Fly secrets, prod's IP — **the authoritative view**. Returns 503 when unhealthy |
| CI | daily, inside `prod-monitor.yml` | Providers only — see caveat below |

> **Don't run `doctor` on prod over `fly ssh`.** It starts a second Python
> process beside the server. On 2026-12-23 that ran the 512 MB machine out of
> memory: the kernel killed uvicorn and campable.co was down for about 6
> minutes. The admin endpoint runs the same checks inside the server, but its
> memory use hasn't been measured yet.

> **The IP matters.** Both state-park providers sit behind WAFs that block by
> address. A `FAIL` on your laptop can be your own IP being blocked while prod
> is fine — and vice versa. Confirm against prod before concluding anything.

That is exactly why the CI step is `continue-on-error: true`. It runs from a
GitHub runner, so it is a **diagnostic attached to the run, not a detector**;
the `/healthz`, `/api/search` and WA `/api/check` steps remain the things that
actually decide whether the monitor fails. Its result is written to the run
summary as a table and uploaded as `dependency-sweep.json`.

The WA `/api/check` step exists because of this caveat: in Nov 2026
GoingToCamp's WAF blocked prod's Fly egress IP, every WA search came back
`unavailable`, and this sweep, running from a runner whose IP was fine, kept
reporting GoingToCamp `ok`. `/api/check` runs inside prod, so it sees what
users see.

### Design note: it uses the real client code

Every check calls the same client the app uses in production — `RecGovClient`,
`GoingToCampClient`, `billing.pro_price_id()`, `auth.jwks_url()`. This is
deliberate. Its predecessor, `scripts/validate_apis.py`, re-implemented the
provider requests with bare `requests` calls, so it could pass while
`providers/` was broken (and fail while it was fine). A health check that
doesn't share a code path with the thing it checks eventually lies.

The one exception is `ReserveAmericaClient.ping()`, added because
`get_availability()` parses a ~2MB Redux payload per 14-day window — far too
expensive for a probe. `ping()` reuses the same session, TLS impersonation and
WAF path in a single request.

---

## Layer 3 — Release gate (`.github/workflows/playwright.yml`)

Unchanged by v1.47. Per-PR smoke + nightly full E2E against **staging**
(`campnw-staging`), opening an issue on nightly failure. This is the
pre-promotion safety net, not a production monitor.

---

## Layer 4 — PostHog

Passive real-user product analytics + error tracking. Keeps the "what did a real
user experience" record that synthetic checks can't reproduce.

### Search latency

A search's time goes almost entirely to the slowest booking system, usually
Oregon (ReserveAmerica, 1 req/s app-wide). Each search reports which source held it:

- **PostHog `search_executed`:**
  - `elapsed_ms` is the time to `[DONE]`.
  - `first_result_ms` is the time to the first card with open sites.
  - `recgov_ms`, `wa_state_ms` and `or_state_ms` are when each source finished, measured on the server.
  - `oregon_pending` counts Oregon parks cut at the 30 s Oregon deadline (`OREGON_DEADLINE_S`) that kept being checked in the background. The user sees "Still checking N…" with a Check again button.
  - `oregon_timeouts` counts Oregon parks that ran out of time and that the background couldn't take (its 24-window cap was full).
  - `total_checked` is the number of campgrounds checked.
- **`fly logs`:**
  - One line per search: `search_stream 30.4s: recgov 20 in 0.7s, or_state 20 in 30.0s (13 pending), … | first result 4.0s`.
  - One line per Oregon park: `ReserveAmerica 402178: 2 windows (1 cached, 1 fetched), 11 requests in 23.4s (175 sites)`. It ends in `(cancelled)` when the park timed out.
    - Oregon is cached per 14-day window for 10 min (`ra_window_cache`), and searches and watch polls share it. A repeat search shows `cached` windows and 0 requests.
    - Parks cut by the deadline or a closed tab keep fetching in the background (at most 24 windows, yielding the 1 req/s limit to live searches): `ReserveAmerica 402178 2027-02-19: background window, 11 requests in 31.2s (cached)`. `background full, N windows dropped` means the cap was hit.
  - Per-request timing and limiter wait are logged at DEBUG.
- **Admin `GET /api/perf`:** percentiles of whole-search durations. For the stream this is the full stream, not the time to start the response.

## Layer 5 — Security scan (`.github/workflows/security-scan.yml`)

One workflow, two modes:

| Mode | When | Scans | On a finding |
|---|---|---|---|
| PR gate | every PR / push to dev, main (called from `pr-checks.yml`) | pip-audit, npm audit (high/critical), zizmor on `.github/workflows` | job fails |
| Nightly | daily 10:30 UTC (`security-nightly.yml`), or Actions → Security Nightly → Run workflow | the above, plus Trivy on the image prod runs and read-only checks of campable.co | one issue per dependency/workflow finding; one count-only issue for image and live findings |

Also on in repo settings (free for a public repo): Dependabot alerts, secret
scanning with push protection, and CodeQL default setup. Those alert through
GitHub's Security tab and notifications, not through this workflow.

**What counts.** Python: every pip-audit vuln (it reports no severity). npm:
high and critical. Image: high with a fix available, and any critical.
zizmor: high (mostly third-party actions not pinned by SHA; policy in
`.github/zizmor.yml`). Live: TLS expiring within 21 days, missing HSTS / CSP /
nosniff / frame protection, `/openapi.json` `/docs` `/.git/HEAD` `/.env`
serving real content, and `campnw.fly.dev` answering (Cloudflare bypass).

**Issues.** Labelled `security` plus a category (`dep-cve`, `image-cve`,
`actions`, `live-config`). Title `[security] <advisory> in <package> (<ecosystem>)`
is the dedupe key: an open issue is left alone while the finding persists and
closed automatically once a clean run of that scanner no longer sees it. Only
issues with the `[security] ` title prefix are ever auto-closed. If a
scanner fails (Trivy can't pull, npm audit endpoint down), one
`[security] Nightly security scan is broken` issue opens and is commented on
each night until a run completes — a broken scan is never read as clean.

**Private findings.** The repo is public, so issues, run logs, step summaries
and artifacts are public too. Image CVEs and live-config findings (exposed
paths, origin bypass, missing headers, TLS expiry) describe what prod is
running right now, so the nightly run reports only their count, in one
`[security] Nightly scan has private findings` issue, and uploads none of their
output. To see the details, run the checks locally:

```bash
.venv/bin/python3 scripts/security_scan.py live --out /tmp/live.json && cat /tmp/live.json
ref=$(fly image show -a campnw --json | jq -r '(.[0] // .) | "\(.Registry)/\(.Repository)@\(.Digest)"')
fly auth docker && trivy image --scanners vuln --severity HIGH,CRITICAL "$ref"
```

The issue closes once a run where both checks completed finds none.

**Accepting a finding.** Add it to `.github/security-allowlist.toml` with a
reason and an `expires` date. Both modes read that file. An expired or undated
entry fails the scan.

**The image scan** uses `FLY_READONLY_TOKEN` (a `fly tokens create readonly`
org token, 1-year expiry from 2026-11-23): it reads the digest prod is running
and pulls it from `registry.fly.io`. It cannot deploy or ssh. When it expires
the scan opens the "broken" issue; recreate it with
`fly tokens create readonly -o personal -x 8760h | gh secret set FLY_READONLY_TOKEN`.


## Restoring a DB backup (`.github/workflows/backup-db.yml`)

The repo is public, so Actions artifacts are downloadable by anyone signed in
to GitHub. The weekly backup is therefore age-encrypted before upload; only
the encrypted `db-backup-YYYYMMDD.tar.gz.age` leaves the runner.

The private key is on Max's machine only: `~/.config/campable/backup-age.key`.
Keep a copy in a password manager — without it the backups can't be read.
The public key is `BACKUP_AGE_RECIPIENT` in the workflow.

Needs `age` installed (`brew install age`).

```bash
dir=$(mktemp -d)
gh run download <run-id> -R MP2EZ/campnw -n db-backup-<run-id> -D "$dir"
age -d -i ~/.config/campable/backup-age.key "$dir"/db-backup-*.tar.gz.age | tar -xzf - -C "$dir"
```

This yields `watches-YYYYMMDD.db` and `registry-YYYYMMDD.db`; rename them to
`watches.db` / `registry.db` before putting them back on the volume.

Before Nov 2026 backups were uploaded unencrypted; those artifacts were
deleted on 2026-11-23 (INFRA-7).
