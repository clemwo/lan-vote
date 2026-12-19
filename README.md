# 🎮 LAN Vote

Pick what your LAN party plays next.

- Sign up with a username and password.
- Create a party, or join one with its 6-letter code or invite link.
- Anyone in the party can add games, like Trackmania.
- Start a **live vote**. Everyone ranks as many games as they like, and results update on every screen as ballots come in.
- The winner is decided by **ranked choice (instant runoff)**. If no game has more than half of the first choices, the game with the fewest is eliminated and those ballots move to their next choice, until one game has a majority. You can expand the results to see every round.

## Deploy on Render (free)

1. Open the repo on [render.com](https://render.com) and choose **New → Blueprint**.
2. Pick this repository. Render reads `render.yaml` and creates the web app plus a Postgres database.
3. Click **Apply** and wait for the build to finish. Your app URL looks like `https://lan-vote-xxxx.onrender.com`.

Free tier notes:
- The web app sleeps after 15 minutes without visitors. The first visit after that takes up to a minute to wake it.
- Render's free Postgres expires after 30 days. Upgrade it, or point `DATABASE_URL` at another Postgres host (for example Neon's free tier) if you want to keep data longer.

## Run it at the party instead

On any laptop with Node.js 22.13 or newer:

```sh
npm install
npm start
```

Everyone on the same network opens `http://<laptop-ip>:3000`. Data is stored in `lan-vote.db` (SQLite) next to the code.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | – | Postgres connection string. If unset, SQLite is used. |
| `SQLITE_FILE` | `lan-vote.db` | SQLite file location |
| `PGSSL` | auto | `on` / `off` to force SSL for Postgres |

## Development

```sh
npm test   # vote-counting tests
```

Code layout: `server.js` (API and live updates via Server-Sent Events), `db.js` (SQLite/Postgres), `irv.js` (vote counting), `public/` (frontend, no build step).
