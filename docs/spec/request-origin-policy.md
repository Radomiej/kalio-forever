# Request origin policy (as-built)

Kalio is a local, single-user app and has no login. Any page open in the user's browser can send requests to
`127.0.0.1`, so the API decides by the browser's `Host` and `Origin` headers who may use it. One pure rule,
`apps/kalio-api/src/common/request-origin-policy.ts`, is applied to every REST controller route
(`RequestOriginMiddleware`) and to every Socket.IO handshake on both transports (`SocketIoAdapter`).

| Request | Rule | Answer when refused |
|---|---|---|
| Any | `Host` is `localhost`, `*.localhost`, an IP address, a name without dots (Docker service, computer name), `*.internal`, or the name of a configured origin (on any port, so UI and API may use different ones) | 403 `HOST_NOT_ALLOWED` |
| Read (`GET`, `HEAD`, `OPTIONS`) | allowed; the browser shows the answer to another site only if CORS allows that site | – |
| Write, or a socket | `Origin` is configured, or equals the address in `Host` (name **and** port) | 403 `ORIGIN_NOT_ALLOWED` (Engine.IO answers a refused WebSocket upgrade with 400) |
| Write or socket without `Origin` | allowed (command line, MCP clients), except with `Sec-Fetch-Site: cross-site` | 403 `ORIGIN_NOT_ALLOWED` |

`Origin: null` (a sandboxed frame, a local file) is never trusted. Refusals are logged with host and origin, never
with a body. `X-Forwarded-Host` is ignored.

## Configuration

Configured origins are `CORS_ORIGIN` and `KALIO_DECISION_FRONTEND_ORIGINS` (comma separated; `localhost` and
`127.0.0.1` count as the same). `resolveCorsOrigins` in `src/cors-origins.ts` turns them into the CORS list.

- **Not set:** any port on this computer.
- **`*`:** treated as not set. A wildcard would let every visited website read the user's data.
- **Own domain, tailnet or tunnel name** (`https://kalio.example.com`): must be listed, otherwise every request gets
  `HOST_NOT_ALLOWED`. An address by IP on the local network works without configuration.
- **Desktop:** the shell passes `http://tauri.localhost,tauri://localhost`; origins are compared as text.

## Files from a workspace

`GET /api/sessions/:id/vfs/serve` and `serve-path/*` return pages that a model may have written. They carry
`Content-Security-Policy: sandbox allow-scripts allow-modals allow-popups allow-forms` and `nosniff`, so the browser
gives them an isolated origin even in their own tab, and their writes arrive with `Origin: null`. `download` and `zip`
are attachments. Do not add an open CORS header here to make a page load its own files with `fetch`.

## Residual risk

- With nothing configured, another web server on the same computer is trusted. Packaged, Docker and desktop starts
  configure an exact origin.
- A non-loopback `KALIO_HOST` exposes Kalio to the network without a login; this policy stops websites, not devices.

## HTML inside messages

Message text comes from models, web pages and files, and Markdown allows raw HTML. `MarkdownViewer` is the only place
that renders it; `rehype-sanitize` runs right after `rehype-raw` with `components/markdown/markdownSchema.ts` (GitHub's
list plus the thinking block, `mark`, `small` and `u`). Scripts, frames, forms, styles, event handlers and page ids are
removed. Mermaid runs with `securityLevel: 'strict'`. Any new place that renders HTML has to use the same schema or a
sandboxed frame without `allow-same-origin`.
