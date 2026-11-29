# Financial Reports Calendar

Tracks upcoming and historical earnings dates for a watchlist of companies, with PDF financial report attachments and a calendar view.

- **Backend:** FastAPI + Postgres (SQLAlchemy, Alembic). A daily job pulls Alpha Vantage's earnings calendar.
- **Frontend:** Next.js calendar, watchlist editor, manual past-event form, and inline split-view PDF preview.
- **Database:** the watchlist, earnings events, and attachment metadata live in Postgres.
  - Configuration (the watchlist) is not stored in the repo.
  - Provider-synced events are **persistent** — past events and "rescheduled to ..." notices are never deleted.
- **Feed:** `GET /api/calendar.ics` serves an iCalendar feed of provider-synced watched events (excludes manually added past entries), if the backend is reachable.

## Setup

```bash
cp .env.example .env        # set ALPHAVANTAGE_API_KEY (free key: https://www.alphavantage.co/support/#api-key)
make setup
make db-up                  # Postgres 16 via docker compose
make migrate                # create tables
make backend                # http://localhost:8000
make frontend               # http://localhost:3000
```

`DATABASE_URL` defaults to the docker-compose database
(`postgresql+psycopg://fin:fin@localhost:5433/fin`).

### Importing an existing watchlist

The watchlist is edited in the UI (or `/api/watchlist`). To import a legacy CSV (`symbol,name` header) once:

```bash
make seed CSV=path/to/watchlist.csv
```

The previous `watchlist.csv` was removed from the repo. Recover it with `git show HEAD:watchlist.csv > /tmp/watchlist.csv`.

## How refreshes work

1. The job runs daily (`REFRESH_CRON`, default `0 6 * * *` in `REFRESH_TZ`), on first start when no refresh has succeeded yet (even if manual events exist), and via "Refresh now" (5-minute cooldown).
2. The raw provider response is stored in `provider_snapshots`. Watchlist edits re-sync from that snapshot, so they cost no API call.
3. Events are upserted into `earnings_events`.
   - If the provider moves a report date for the same fiscal period, the old row is kept with `rescheduled_to` set. It stays visible permanently.
   - Manually added events (`source = "manual"`) are skipped during syncs so refreshes never overwrite or reschedule them.
   - Events of symbols later removed from the watchlist are kept but hidden. Use `?include_unwatched=true` to see them.
4. Run history, status and cooldown are stored in `job_runs`, so they survive restarts.
   A Postgres advisory lock prevents overlapping refreshes, even across workers.

## Manual past events

Future events are synced from Alpha Vantage. To record historical reports for a watchlist company, click any past date on the calendar or use **Add Past Event** (backed by `POST /api/reports`, `PUT /api/reports/{event_id}`, and `DELETE /api/reports/{event_id}`):

- Enforces watchlist membership, a strictly past `report_date` (in `REFRESH_TZ`), and `fiscal_date_ending <= report_date`.
- Blocks exact `(symbol, report_date)` duplicates and warns on duplicate fiscal periods or events within 60 days (overrideable with confirmation).
- Provider-synced events cannot be edited or deleted. Deleting a manual event also removes its attached PDFs from storage.

## PDF report attachments

PDFs (press releases, 10-Q/10-K, earnings decks; up to 50 MB) can be attached to any event — including while creating a manual event — and previewed inline in a split-view dialog (`/api/reports/{event_id}/attachments` and `/api/attachments/{id}`).

- Set `STORAGE_BACKEND=local` (default, writes to `LOCAL_STORAGE_DIR`, default `data/uploads`) or `STORAGE_BACKEND=s3` (see `.env.example` for `S3_*` settings).

## Tests

```bash
make db-up
# fin_test must exist (tables are TRUNCATED, use a throwaway database):
docker compose exec db createdb -U fin fin_test
make test-backend           # TEST_DATABASE_URL overrides postgresql+psycopg://fin:fin@localhost:5433/fin_test
make test-frontend
```

## Schema changes

```bash
cd backend && .venv/bin/alembic revision --autogenerate -m "describe change"
make migrate
```
