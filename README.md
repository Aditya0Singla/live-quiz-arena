# Live Quiz Arena

Two-portal real-time live quiz game (zero external npm dependencies) designed to run on any Node.js web server or Docker host with a permanent URL.

## Portals

- **Player Portal:** `/` (or `/player`) — player name, question count (`X / N`), live 30s timer, answer input, live score, and post-question leaderboard.
- **Admin Portal:** `/admin` — current question, live answer distribution, all players' live scores, automatic leaderboard after every question, **Show/Hide Answer** toggle, CSV export, and **Manage Questions** editor (strict sequential order — never shuffled).
- **Health Check:** `/health`

## Scoring Rules

- **Time limit:** 30 seconds per question (server-authoritative).
- **Wrong / unanswered:** `0 pts`
- **Correct:** `500 + round(500 × remainingTime / 30)` (`500` to `1,000 pts`; faster answers score higher).

## Run Locally

```powershell
cd F:\live-quiz
node server.js
```

Open:
- Players: `http://localhost:3000/` (or the Wi-Fi LAN URL printed in the terminal)
- Admin: `http://localhost:3000/admin`

Optional Admin PIN protection:
```powershell
$env:ADMIN_PIN="1234"; node server.js
```

## Deploy for a Permanent, Non-Expiring Public URL

Because this app has **zero npm dependencies**, it deploys in under 2 minutes on any host:

### Option 1 — Render (Free permanent URL, easiest)
1. Push `F:\live-quiz` to a GitHub repository.
2. On [render.com](https://render.com), click **New → Blueprint** (it auto-reads `render.yaml`) or **New → Web Service**.
3. Set Start Command: `node server.js`, Health Check Path: `/health`.
4. (Optional) Add environment variable `ADMIN_PIN` to lock `/admin`.
5. You get a permanent `https://your-app.onrender.com` link:
   - Players: `https://your-app.onrender.com/`
   - Admin: `https://your-app.onrender.com/admin`

> Note: On Render's free tier, the server sleeps after ~15 minutes with no traffic and wakes up in ~30–50 seconds on the first request (the URL never expires). Open it 1 minute before your quiz starts so everyone joins instantaneously.

### Option 2 — Railway / Fly.io / Koyeb / Any VPS / Docker
- Included `Dockerfile` and `Procfile` work out of the box on any Docker or Node.js host.
- Set `PORT` (provided automatically by hosts) and optionally `ADMIN_PIN`.

## Updating Questions

Replace `questions.json` (in exact order — questions and options are never shuffled), or click **Manage Questions** in `/admin` to paste or import a `.json` file.
