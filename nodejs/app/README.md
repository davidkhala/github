# GitHub Stars Housekeeper (`nodejs/app`)

A dual-mode web application for querying and housekeeping all of your starred GitHub repositories grouped by owner (**Users** and **Organizations/Teams**).

- **GitHub Pages (Static Mode)**: Runs purely in the browser and calls `https://api.github.com` directly via CORS (no backend required).
- **Local Node.js Server Mode**: Serves the UI via `server.js` with optional server-side `GITHUB_TOKEN` and in-memory caching.

## Features

- **Owner-centric view**: Groups every starred repository by owner (`User` or `Organization`), with counts, languages, archived/stale badges, and collapsible repo lists.
- **Housekeeping filters**: Quickly surface archived repos, stale repos (no push in 365+ days), forks, single-star owners, multi-star owners, or filter by language and search text.
- **1-click & bulk unstar**: Unstar individual repositories (with an instant **Undo / Re-star** toast) or select multiple repos / entire owners with a confirmation modal.
- **Flexible authentication**:
  - Server-side `GITHUB_TOKEN` environment variable or `.env` file (local server mode)
  - In-browser Personal Access Token (kept in browser memory, with optional per-tab `sessionStorage`)
  - Read-only lookup by any public GitHub username (also supports `?user=<username>` URL query parameter)
- **Export**: Download the currently filtered view as CSV or JSON.

## GitHub Pages Deployment (Static Mode)

This repository includes [`.github/workflows/pages.yaml`](../../.github/workflows/pages.yaml), which deploys `nodejs/app/public` to GitHub Pages automatically on pushes to `main`.

1. One-time repo setup: in GitHub **Settings → Pages → Build and deployment → Source**, select **GitHub Actions**.
2. Once deployed, open `https://davidkhala.github.io/github/` (or `https://davidkhala.github.io/github/?user=davidkhala` for direct read-only lookup).
3. To enable 1-click/bulk Unstar in GitHub Pages mode, paste a Personal Access Token in the **Personal Access Token** tab (sent directly from your browser to `api.github.com`).

> **PAT scopes**: Classic tokens need `public_repo` (or `repo` for private stars). Fine-grained tokens need **Starring: Read and write**.

## Local Node.js Server Mode

Install dependencies in the parent `nodejs/` folder first (this app reuses `octokit` from `../node_modules`):

```powershell
cd nodejs
npm install
```

### Option 1: Using GitHub CLI token (PowerShell)

```powershell
cd nodejs\app
$env:GITHUB_TOKEN = gh auth token
npm start
```

### Option 2: Using GitHub CLI token (Bash)

```bash
cd nodejs/app
GITHUB_TOKEN=$(gh auth token) npm start
```

### Option 3: Using `.env`

Create `nodejs/app/.env` (ignored by git):

```env
GITHUB_TOKEN=ghp_your_token_here
PORT=3000
HOST=127.0.0.1
```

Then run `npm start` inside `nodejs/app` and visit `http://127.0.0.1:3000`.

## Environment Variables (Local Server Mode)

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP server port |
| `HOST` | `127.0.0.1` | HTTP server bind address |
| `GITHUB_TOKEN` | `""` | Default GitHub Personal Access Token |
| `GITHUB_BASE_URL` | `""` | Optional GitHub Enterprise Server API base URL |

## REST API Endpoints (Local Server Mode)

- `GET /api/config` — Returns `{ hasServerToken, hasBaseUrl }`
- `GET /api/me` — Returns authenticated user info if a token is available
- `GET /api/stars?username=...&refresh=1` — Fetches starred repositories grouped by owner with summary metrics
- `DELETE /api/stars/:owner/:repo` — Unstars a repository
- `PUT /api/stars/:owner/:repo` — Stars (or re-stars) a repository
- `POST /api/stars/bulk-unstar` — Body `{ "repos": [{ "owner": "...", "repo": "..." }] }`

## Running Tests

```powershell
cd nodejs\app
npm test
```
