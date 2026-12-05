# Aster

Aster is a personal executive assistant built with [eve](https://eve.dev). It focuses on:

- personal finance: transaction capture, spending and cashflow reports, budgets, savings goals, account analysis, portfolio valuation, watchlists, and market summaries;
- social CRM: contacts, interactions, meetings, birthdays and important dates, follow-up reminders, and catch-up nudges;
- capture and recall: notes, tasks, links, receipts, typed search, smart reminders, page/price watches, and text-based approvals.

Proactivity is pull-surfaced: eve cannot push outbound messages to Keiki, so the `briefing` memory slot injects an agenda block at the start of each turn with due nudges, new triggered watches, catch-ups, and pending approvals. For true push behavior, configure a daily Keiki loop that messages the agent something like `morning brief`.

## Local setup

```bash
npm install
cp .env.example .env.local
docker run -d --name aster-pg -e POSTGRES_PASSWORD=aster -p 54329:5432 postgres:17
```

Set `DATABASE_URL` in `.env.local`:

```bash
DATABASE_URL=postgres://postgres:aster@localhost:54329/postgres
```

Then run:

```bash
npm run dev
```

The schema is created idempotently on first database use. `eve dev` does not fire schedules automatically; trigger the heartbeat locally with:

```bash
curl -X POST http://localhost:2000/eve/v1/dev/schedules/heartbeat
```

## Environment

- `DATABASE_URL` — required Postgres connection string.
- `OWNER_IDENTITIES` — comma-separated `authenticator:principalId` identities that map to the owner's tenant, for example a Keiki conversation identity.
- `OWNER_TIMEZONE` — IANA timezone used by time instructions and as the default brief timezone; defaults to `UTC`.
- `KEIKI_SIGNING_SECRET` — optional Keiki webhook signing secret, if the Keiki extension is configured to require it.

Local eve development and same-project Vercel OIDC principals map to the `owner` tenant. Other authenticated user principals receive isolated `${authenticator}:${principalId}` tenants. Runtime/schedule principals have no personal tenant.

## Channels and integrations

The agent serves eve's web/TUI channel and the Keiki extension. Keiki replies work as ordinary channel responses, but eve does not initiate outbound Keiki messages.

`calendar` and `email` are explicit stubs returning `connected: false`; they are placeholders until Google Calendar/Gmail are added through an MCP connection.

## Development checks

```bash
npm run typecheck
npm run build
```
