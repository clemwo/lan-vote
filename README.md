# 🎮 LAN Vote

Pick what your LAN party plays next.

- Join as a **guest** with just a name, or sign up with a username and password. A guest's phone remembers them for 30 days, and a guest can set a password later to keep the account. Guest names are reserved, so nobody else can take them.
- Create a party, or join one with its 6-letter code or invite link.
- Everyone can add their **Steam account** on the start page or in the party, so people can add each other as friends in seconds. Only a **friend code** (Steam: Friends → Add a Friend) or a **profile link** is accepted; a plain name is refused with a hint, because names are not unique. The app converts between the two and shows everyone the friend code with a copy button, a profile link and, on computers, an "Add on Steam" button that opens the Steam app. Custom profile links (steamcommunity.com/id/…) are looked up on Steam to find the friend code. Players without an account entry get a reminder in the party.
- The host can **remove people** from the party. Removed people cannot rejoin with the code until the host lets them back in, and their vote in a running poll is dropped.
- Anyone in the party can add games, like Trackmania. While typing, matching **Steam** and **GOG** games are suggested; pick one to show its **price** (in €, with discounts), whether it supports **LAN**, **online** or **same-PC** play, and a link to its store page. Every game also gets a **price comparison** across PC stores (Steam, GOG, Epic Games Store, Ubisoft Store, Fanatical, GreenManGaming and more), cheapest first.
- Games that are not on Steam (for example free or open-source games) can be added too, with an optional **link** (website or download page).
- Steam games show roughly how much **disk space** they need (from Steam's system requirements).
- Anyone who added a game, and the host, can set the **max player count**, **disk space** and **LAN / online** by hand. Manual values win over Steam's data.
- Everyone can **rate** each game on four 1–5 scales: **fun**, **setup effort** (how hard it is to get it running or host a server), **round length** and **luck or skill**. There is also a yes / no question, **"Is Sören too good at this game?"**, shown as the percentage of people who said yes. The averages appear on the game and on the ballot. Tap a choice again to clear it.
- Start a **live vote**. Everyone ranks as many games as they like. The vote shows who it is still waiting for. Results stay **hidden** while the vote runs, also from the API, so nobody follows the crowd.
- The vote **ends by itself** once everyone who is online has voted. Someone whose connection drops (for example, their phone screen turns off) still counts as online for 45 seconds, so the vote does not end before they could vote. Only the host can **reveal the results** early. The person who started the vote, or the host, can cancel the vote or **restart** it: all ballots are discarded and a new vote starts with the current game list.
- The host picks how the results appear, on everyone's phone at the same time, also when the vote ends by itself:
  - **🎬 Cinematic:** a show of about 30 seconds. Spotlights, the bars fill one by one, each runoff round knocks a game out, then a podium with third and second place, a drum roll, and the winner with a fanfare and confetti. Sound is made in the browser and can be muted; anyone can skip.
  - **⚡ Quick:** a short drum roll, the podium and confetti.
  - **📊 Instant:** the results appear straight away (the default).
  Each phone plays the show once; "Watch the show again" replays it.
- The results list the final **standings**. The winner is first; every other game is ranked by the votes it had in the last round it took part in. Games with the same number of votes **share a place** (1, 2, 2, 4), also on the podium.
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

## Where game info comes from

- **Steam store** (public, no API key): search, price, and the LAN/online/split-screen categories. Steam's categories are not always complete; for example, Counter-Strike 2 is only tagged "Multi-player". The app counts plain multiplayer and cross-platform multiplayer as online.
- **PCGamingWiki** (best effort): player counts per mode. Its servers often block requests from cloud hosts, so the app works fine without it, and players can enter the max player count themselves.
- **GOG catalog** (public, no API key): search, price in € and multiplayer / co-op features. GOG does not say whether multiplayer is LAN or online.
- **CheapShark** (public, no API key): prices in all stores it tracks, in US dollars. Games are matched by Steam app id, or by exact title. EA app and Battle.net publish no prices, so they are not included. Free games have no prices.
- Store data is cached in the database and refreshed every 6 hours. CheapShark lookups run one at a time to stay within its rate limits.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | – | Postgres connection string. If unset, SQLite is used. |
| `SQLITE_FILE` | `lan-vote.db` | SQLite file location |
| `PGSSL` | auto | `on` / `off` to force SSL for Postgres |
| `STEAM_CC` | `de` | Steam store country, which decides the currency |
| `STEAM_LANG` | `german` | Steam store language |
| `GOG_CC` / `GOG_CURRENCY` | `DE` / `EUR` | GOG store country and currency |
| `ONLINE_GRACE_MS` | `45000` | How long someone counts as online after their connection drops |

Behind an HTTP proxy, start Node with `NODE_USE_ENV_PROXY=1` so the Steam lookups use `HTTPS_PROXY`.

## Development

```sh
npm test   # vote-counting tests
```

Code layout: `server.js` (API and live updates via Server-Sent Events), `db.js` (SQLite/Postgres), `irv.js` (vote counting), `steam.js` (Steam and PCGamingWiki lookups), `stores.js` (GOG and CheapShark), `public/` (frontend, no build step).
