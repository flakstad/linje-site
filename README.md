# linje-site

Public landing, docs, and self-service acquisition site for Linje.

## Goals

- communicate the product boundary clearly: transactional outbound + inbound webhooks
- provide an honest free-preview path and a clear route into self-service signup
- keep marketing/site concerns separate from core control-plane runtime

## Local preview

```bash
cd /Users/andreas/Projects/linje-site
python3 -m http.server 8787
# open http://localhost:8787
```

## Language versions

Bokmål is the main site language. Each public page has an English counterpart under `/en/`.
Paired pages have their own canonical URLs, reciprocal `hreflang` links, and a language switch
immediately before sign-in and signup in the main navigation. English signup passes `lang=en` to the portal.
The site checks keep the prices and message allowances in sync across the two languages.

## Practical guides and runnable example

The public `/guides/` hub links two implementation articles:

- `/guides/receive-email-nodejs/` — inbound email and attachments to a verified, durable receiver
- `/guides/reply-to-email-object/` — use the same receiver for object-correlated replies

Both use `examples/inbound-replies/`, a dependency-free Node.js 24 example with SQLite storage,
a signed local simulator, and HTTP/download tests. The JavaScript runtime is intentional for
these Node.js integration tutorials. Run it from a private directory; see the example README.

After changing the example, rebuild its deterministic public download and run the site checks:

```sh
python3 scripts/package-example.py
python3 scripts/package-example.py --check
node --test examples/inbound-replies/example.test.mjs
node scripts/check-guides.mjs
node scripts/check-footers.mjs
```

The guides embed the receiver's actual signature and transaction functions. Keep those excerpts
in sync with `server.mjs`; `check-guides.mjs` verifies them. All three guide pages are in the sitemap
and reuse the existing analytics/attribution script with distinct `data-surface` values.

For a full local integration check against a Linje source checkout:

```sh
python3 scripts/verify-guides-integration.py --linje-source /path/to/linje
python3 scripts/verify-guides-integration.py --language en --linje-source /path/to/linje
```

This requires Clojure, Node.js 24, curl, unzip, and a free port 3000. It downloads the example from
a temporary preview, extracts and runs the commands from the rendered guides, and starts a real
Linje HTTP API with an isolated database and outbound sending disabled. It verifies MIME parsing,
Linje-generated webhook signatures, byte-for-byte attachment downloads, reply-route metadata,
replay after receiver restart, second replies, and route deactivation. Only hostnames, test
credentials, and documented placeholders are substituted; the downloader's API origin is mapped
to the local engine. Temporary servers and storage are cleaned up automatically. This check does
not cover public DNS, TLS, SMTP transport, or delivery through an external outbound provider.

## Configuration

`site-config.js` is safe to load when analytics are not configured. Local previews remain a no-op
and log a clear warning. Supported values:

- `analyticsEndpoint`: optional endpoint for conversion events
- `posthogKey`: PostHog project token, injected during the Pages build
- `posthogHost`: PostHog ingest host; defaults to EU Cloud
- `posthogDebug`: enable PostHog debug output locally

The Pages workflow reads these GitHub repository variables:

- `LINJE_POSTHOG_KEY` — the public project token for the shared PostHog project
- `LINJE_POSTHOG_HOST` — optional; defaults to `https://eu.i.posthog.com`

Linje may share the PostHog project with other products. Its custom events use a `linje.` namespace,
and every event carries `product: "linje"`, so funnels and dashboards can isolate Linje traffic.

The public site captures:

- automatic `$pageview` and `$pageleave` events
- `linje.landing_viewed` as the stable first step in the commercial funnel
- `linje.cta_clicked` for elements with `data-track`
- `linje.signup_started` when the visitor follows a self-service CTA

Every event carries `surface`, `first_surface`, `entry_path`, and first-touch UTM properties. Portal
links carry the same bounded attribution plus PostHog's opaque anonymous id through magic-link
signup, allowing server-side activation events to join the acquisition journey. The integration
uses PostHog's always-on cookieless mode, disables autocapture and session replay, does not create
person profiles, strips query strings from captured URLs, and sends `$ip: null`. First-touch values
live only in the browser tab's session storage. Do not add email addresses, form contents, message
bodies, attachment names, or application metadata to event properties.

Enable **Cookieless server hash mode** under PostHog project settings before setting the token;
PostHog ignores cookieless events when the project-side setting is disabled.

## Google Search Console

The Google Search Console Domain property is configured, and the repository exposes `robots.txt`
and `sitemap.xml`. After deployment:

1. Submit or resubmit `https://linje.systems/sitemap.xml`.
2. Inspect the nine market-surface URLs and request indexing if Google has not discovered them.
3. Use query, page, and country reports as the acquisition layer; use PostHog for on-site CTA and
   access-flow behavior.

Search Console changes remain external production actions and are not performed by this repository.

## Deploy (GitHub Pages)

This repo includes `.github/workflows/deploy-pages.yml`.
It also includes `CNAME`, so the Pages artifact declares the production domain `linje.systems`.

Expected settings in GitHub:

1. Enable Pages for the repository.
2. Source: GitHub Actions.
3. Set the custom domain to `linje.systems` in the Pages settings if GitHub has not picked it up automatically.
4. Push to `main` to deploy.

New and existing users sign in at `https://api.linje.systems/portal/login`; a first login creates
the account automatically. Do not add a browser-side endpoint that requires Linje admin
credentials.
