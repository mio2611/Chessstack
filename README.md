<p align="center">
  <img src="logos/logo.svg" alt="Chessstack Logo" width="120" />
</p>

<h1 align="center">Chessstack</h1>

<p align="center">
  A self-hosted web application for learning and drilling chess openings using spaced repetition.
</p>

<p align="center">
  Build your own opening repertoire on an interactive board, train with intelligent spaced repetition,
  prepare against specific opponents, and review your games - all self-hosted, all yours.
</p>

> This is an independent fork of
> [PvtTwinkle/Chessstack](https://github.com/PvtTwinkle/Chessstack). It has diverged
> significantly from the original and is developed separately.

---

<p align="center">
  <img src="docs/screenshots/build.png" alt="Build Mode" width="400" />
  &nbsp;&nbsp;
  <img src="docs/screenshots/drill.png" alt="Drill Mode" width="400" />
</p>
<p align="center">
  <img src="docs/screenshots/prep.png" alt="Opponent Prep" width="400" />
</p>

---

## Features

### Repertoire Building

Build your opening repertoire on an interactive board. As you play moves, the app
shows candidate moves from multiple sources to help you choose your lines:

- Book moves from opening theory
- Master game statistics from 8.8 million+ games (ELO 2500+)
- Famous player lines (legends, super-GMs, streamers)
- Crowd-sourced Lichess data broken down by rating bracket
- Stockfish engine evaluations

You can annotate any move with notes, bulk-import variations from PGN files, and
export your full repertoire as PGN.
The repertoire is shown as a horizontal tree that lists
variations left to right, with collapsible branches and links between
transpositions. A move of your opponent and your only reply to it share a box with
two clickable halves; a move still waiting for an answer is marked "no reply". Opened on a line, it starts from the nearest branching above that
position, and a centred view follows the board when it leaves the branch. Your own moves are filled,
and the selected move is ringed. Branches are ordered by their
number of variations. A move with continuations shows its leaf, trouble-spot and
transposition counts, shown once per box. A single leaf is not counted.
Your moves with a mature card are filled in green, and a branch shows how many of
its cards are mature (from two cards). Cards past a transposition count in the
branch that holds the position. Moves before a custom start position (Set Start)
are never reviewed, so they are neither counted nor shown as mature. Without a
custom start, every move is reviewed, your first one included.
The number of leaves of a branch is shown next to a leaf icon.
A move with siblings also shows its share of their variations.
A box whose opening name differs from the one before shows what is new in it
under the moves, with the full name as a tooltip.

### Training

The drill system uses the FSRS spaced repetition algorithm to schedule your reviews.
The board auto-plays your opponent's moves, you respond, and the algorithm adjusts
the schedule based on how well you know each position.

Puzzles are pulled from the Lichess puzzle database. You can filter them by rating,
theme and opening family, or restrict them to the openings in your repertoire. An
adaptive puzzle rating follows your results.

The opening trainer lets you play against a computer opponent whose moves are
weighted by real game statistics, from the Lichess or masters database.

### Endgames

Drill endgame positions with up to 7 pieces. Each move is checked against the
[Lichess tablebase](https://tablebase.lichess.ovh), and reviews are scheduled
automatically from your results. The positions are not bundled with the image: see
[Importing endgame positions](#importing-endgame-positions).

### Preparation

Download an opponent's games from Lichess or Chess.com to see their most-played
moves and find gaps in your repertoire. Add any missing lines directly from the
prep view and export them as drill cards.

For post-game review, paste a PGN or import games to see where you or your opponent
deviated from your prep. You can add new moves to your repertoire right from the
review screen. Once you have added a move, **Open in Build** opens the
repertoire in a new tab at the position after the last move you added.

The review screen can also scan a game for middlegame mistakes. The positions you
keep become cards in the anti-blunder drill.

### Engine analysis

Interactive analysis and game scanning run Stockfish (WebAssembly) in your browser,
so they do not depend on the server's CPU. The trainer's final evaluation still uses
the Stockfish binary on the server.

### Dashboard & Analytics

The dashboard shows what to do now: due cards per module, review streaks and
the next review.

The gap finder detects popular opponent moves your repertoire doesn't cover, based
on Lichess games around your rating. You can narrow it to the lines below a given
position. Without a custom start position, a Black repertoire is also checked against
White's first moves. The stats page charts deck composition, workload, retention and lapses per
opening.

You can also set daily, weekly, or monthly puzzle goals.

---

## Quick Start

### Requirements

- [Docker](https://docs.docker.com/get-docker/)
- [Docker Compose](https://docs.docker.com/compose/install/) (included with Docker Desktop)

### Docker Setup

**1. Create a `docker-compose.yml` file:**

```yaml
services:
  app:
    image: ghcr.io/mio2611/chessstack:latest
    container_name: chessstack-app
    restart: unless-stopped
    ports:
      - '3000:3000'
    environment:
      - DATABASE_URL=postgresql://chessstack:chessstack_secret@postgres:5432/chessstack
      - ORIGIN=http://localhost:3000
      - DEFAULT_USERNAME=admin
      - DEFAULT_PASSWORD=changeme
      - REGISTRATION_MODE=invite
      - BODY_SIZE_LIMIT=10485760 # 10 MB, for large PGN imports
    depends_on:
      postgres:
        condition: service_healthy
    healthcheck:
      test: ['CMD', 'wget', '-qO-', 'http://localhost:3000/api/health']
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 30s
  postgres:
    image: postgres:17-alpine
    container_name: chessstack-postgres
    restart: unless-stopped
    environment:
      POSTGRES_DB: chessstack
      POSTGRES_USER: chessstack
      POSTGRES_PASSWORD: chessstack_secret
    ports:
      - '127.0.0.1:5432:5432' # local access only, used by the import scripts
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U chessstack']
      interval: 10s
      timeout: 5s
      retries: 5
volumes:
  pgdata:
```

The `latest` image is built from the most recent version tag, so it may not include
the newest changes on `main`.

**2. Start the app:**

```bash
docker compose up -d
```

**3. Open your browser:**

```
http://localhost:3000
```

Log in with the username and password you set above. Change the default password
after your first login.

---

## Included Data

The Docker image ships with four reference datasets that load automatically on first
startup - no extra steps required:

| Dataset              | Description                                                                                                                                                     | Approx. Size |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **Masters Database** | ~8.8M moves from master-level games (ELO 2500+). Powers the "Masters" tab. Filtered to positions that have only occurred at least two times.                    | ~131 MB      |
| **Lichess Puzzles**  | Opening-tagged tactical puzzles. Powers the Puzzles page.                                                                                                       | ~69 MB       |
| **Stars Database**   | Moves from famous players throughout chess history. Powers the "Stars" tab.                                                                                     | ~34 MB       |
| **Players Database** | Most-played moves from the Lichess Open Database by rating bracket. Powers the "Players" tab. Filtered to positions that have only occurred at least 100 times. | ~14 MB       |

The first boot takes a little longer while the data loads into PostgreSQL.
Check `docker compose logs -f app` for progress. Subsequent startups skip this step
entirely.

---

## Importing endgame positions

The endgame module starts empty. Import the positions once, from a clone of this
repository, with the stack running:

```bash
pip install requests psycopg2-binary
DATABASE_URL=postgresql://chessstack:chessstack_secret@localhost:5432/chessstack \
  python scripts/endgame-import.py
```

Add `--verify` to check each position against the Lichess tablebase. This is much
slower. The positions come from
[chessendgametraining](https://github.com/supertorpe/chessendgametraining) (GPL-3.0).

---

## Configuration

| Variable                       | Required  | Description                                                                                                                           |
| ------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                 | Yes       | PostgreSQL connection string. Default points to the `postgres` container on the internal Docker network.                              |
| `ORIGIN`                       | Yes       | The URL you use to access the app. Change this if using a reverse proxy (e.g. `https://chess.yourdomain.com`). Required for security. |
| `DEFAULT_USERNAME`             | First run | Username created when the database is empty. Ignored after first run.                                                                 |
| `DEFAULT_PASSWORD`             | First run | Password created when the database is empty. **Change this before first run.** Ignored after first run.                               |
| `STOCKFISH_BIN`                | No        | Path to the Stockfish binary. Default: `/usr/games/stockfish` (pre-installed in the Docker image).                                    |
| `REGISTRATION_MODE`            | No        | `invite` (admin creates users) or `open` (anyone can register at `/register`). Default: `invite`.                                     |
| `GAME_IMPORT_INTERVAL_MINUTES` | No        | How often (in minutes) the app syncs games from Lichess & Chess.com for review. `0` = manual only. Default: `0`.                      |
| `BODY_SIZE_LIMIT`              | No        | Maximum request size in bytes. The default (512 kB) is too small for large PGN imports.                                               |

---

## Updating

```bash
docker compose pull && docker compose up -d
```

---

## Backup & Restore

Your data lives in the PostgreSQL container's named volume (`pgdata`).

Back up:

```bash
docker exec chessstack-postgres pg_dump -U chessstack chessstack > backup.sql
```

Restore into an empty database, **before** the app starts. The first command
permanently deletes the current database, so check your backup file first.

```bash
docker compose down -v
docker compose up -d --wait postgres
docker exec -i chessstack-postgres psql -U chessstack -v ON_ERROR_STOP=1 chessstack < backup.sql
docker compose up -d
```

---

## Reverse Proxy

If you expose Chessstack through Nginx Proxy Manager, Caddy, or Traefik, set
`ORIGIN` to your full domain:

```yaml
- ORIGIN=https://chess.yourdomain.com
```

SvelteKit uses the `ORIGIN` value to validate requests and prevent cross-site
attacks. When `ORIGIN` starts with `https://`, cookies are automatically marked
as secure.

---

## Health Check

```
GET /api/health
```

Returns `{ "status": "ok", "db": "ok" }` when the app and database are running.
No authentication required. Compatible with
[Uptime Kuma](https://github.com/louislam/uptime-kuma) and other monitoring tools.

---

## Built With

|                                                              |                                 |
| ------------------------------------------------------------ | ------------------------------- |
| [SvelteKit](https://kit.svelte.dev/)                         | Full-stack framework            |
| [PostgreSQL](https://www.postgresql.org/)                    | Database                        |
| [Chessground](https://github.com/lichess-org/chessground)    | Interactive board UI            |
| [chess.js](https://github.com/jhlywa/chess.js)               | Move validation and PGN parsing |
| [Stockfish](https://stockfishchess.org/)                     | Chess engine analysis           |
| [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) | Spaced repetition algorithm     |
| [Drizzle ORM](https://orm.drizzle.team/)                     | TypeScript ORM                  |

---

## Acknowledgments

Chessstack uses data from the following open-source projects:

- **[Chessmont](https://www.kaggle.com/datasets/chessmontdb/chessmont-big-dataset)** - Master game database (CC BY-SA 4.0)
- **[Lichess Puzzle Database](https://database.lichess.org/#puzzles)** - Tactical puzzles (CC0)
- **[Lichess Chess Openings](https://github.com/lichess-org/chess-openings)** - ECO opening names (CC0)
- **[Lichess Open Database](https://database.lichess.org/)** - Player game data (CC0)
- **[PGN Mentor](https://www.pgnmentor.com/)** - Classic player game archives
- **[Lichess](https://github.com/lichess-org/lila)** - Sound assets (AGPL v3+)
- **[Lichess Tablebase](https://tablebase.lichess.ovh)** - Endgame validation
- **[chessendgametraining](https://github.com/supertorpe/chessendgametraining)** - Endgame positions (GPL-3.0)

See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for full attribution and license details.

## License

Chessstack is licensed under the [GNU Affero General Public License v3.0 or later](LICENSE) (AGPL-3.0-or-later).

You are free to self-host, modify, and redistribute this software. If you run a
modified version as a network service, you must make your source code available
to its users under the same license. See the [LICENSE](LICENSE) file for full terms.
