# Changelog

## 0.1.0

First tagged release.

### Added

- Live dashboard for opencode v2 sessions: tool stream, session status, transcript detail, cost tracking, system panel, stall alerts.
- Claude Code sessions next to opencode's, linked to the opencode sessions they delegated to.
- Experimental 2D view, off by default. It needs user-supplied sprites in `public/2d/`.
- `HOST` and `OC_ALLOWED_HOSTS` settings.
- Security tests and a GitHub Actions workflow running `npm test`.

### Security

- The server now binds `127.0.0.1` by default. It used to listen on all interfaces.
- Requests are refused unless `Host` is a local name on the server port (DNS rebinding) and `Origin`, when present, matches.
- Removed `Access-Control-Allow-Origin: *`. Only `GET` and `HEAD` are accepted.
- Added a Content-Security-Policy, `X-Content-Type-Options`, `Referrer-Policy` and `Cross-Origin-Resource-Policy`.
- Static file serving compares against the public directory with a path separator, so a sibling such as `public-evil` can no longer be reached. Malformed or NUL-containing paths return 400.
- `maxLines` on `/api/log-archive` is capped at 2000.

### Changed

- Minimum Node.js is 22.13, where `node:sqlite` needs no flag.
- The 2D sprites and backdrops are no longer part of the repository, because they come from a commercial game and cannot be redistributed.
