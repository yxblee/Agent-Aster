type Sql = {
  unsafe: (query: string, params?: unknown[]) => Promise<Record<string, any>[]>;
  end: () => Promise<void>;
};

const SCHEMA = `
create table if not exists profile (
  tenant text primary key,
  data jsonb not null default '{}'::jsonb
);

create table if not exists notes (
  id uuid primary key default gen_random_uuid(),
  tenant text not null,
  kind text not null check (kind in ('note','task','link','idea','receipt')),
  title text,
  body text,
  url text,
  tags text[] not null default '{}',
  due_at timestamptz,
  priority integer,
  status text not null default 'open' check (status in ('open','done','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search_text tsvector generated always as (
    to_tsvector('english', coalesce(title,'') || ' ' || coalesce(body,'') || ' ' || coalesce(url,'') || ' ' || coalesce(array_to_string(tags,' '),''))
  ) stored
);
create index if not exists notes_tenant_idx on notes(tenant);
create index if not exists notes_search_idx on notes using gin(search_text);

create table if not exists accounts (
  id uuid primary key default gen_random_uuid(),
  tenant text not null,
  name text not null,
  type text not null check (type in ('checking','savings','credit','brokerage','retirement','cash','loan','other')),
  institution text,
  balance numeric not null default 0,
  currency text not null default 'USD',
  updated_at timestamptz not null default now()
);
create index if not exists accounts_tenant_idx on accounts(tenant);

create table if not exists transactions (
  id uuid primary key default gen_random_uuid(),
  tenant text not null,
  occurred_on date not null,
  amount numeric not null,
  currency text not null default 'USD',
  merchant text,
  category text,
  account_id uuid references accounts(id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists transactions_tenant_date_idx on transactions(tenant, occurred_on);
create index if not exists transactions_tenant_merchant_idx on transactions(tenant, merchant);

create table if not exists budgets (
  tenant text not null,
  category text not null,
  monthly_limit numeric not null,
  primary key (tenant, category)
);

create table if not exists savings_goals (
  id uuid primary key default gen_random_uuid(),
  tenant text not null,
  name text not null,
  target numeric not null,
  current numeric not null default 0,
  due_on date
);
create index if not exists savings_goals_tenant_idx on savings_goals(tenant);

create table if not exists holdings (
  id uuid primary key default gen_random_uuid(),
  tenant text not null,
  account_id uuid references accounts(id) on delete set null,
  symbol text not null,
  quantity numeric not null,
  cost_basis_per_unit numeric not null,
  currency text not null default 'USD'
);
create index if not exists holdings_tenant_idx on holdings(tenant);

create table if not exists watchlist (
  tenant text not null,
  symbol text not null,
  primary key (tenant, symbol)
);

create table if not exists contacts (
  id uuid primary key default gen_random_uuid(),
  tenant text not null,
  name text not null,
  emails text[] not null default '{}',
  phones text[] not null default '{}',
  company text,
  title text,
  how_met text,
  notes text,
  tags text[] not null default '{}',
  birthday date,
  last_contacted_at timestamptz,
  contact_every_days integer
);
create index if not exists contacts_tenant_idx on contacts(tenant);

create table if not exists interactions (
  id uuid primary key default gen_random_uuid(),
  tenant text not null,
  contact_id uuid not null references contacts(id) on delete cascade,
  occurred_at timestamptz not null default now(),
  kind text not null check (kind in ('meeting','call','message','email','note')),
  summary text not null
);
create index if not exists interactions_contact_idx on interactions(tenant, contact_id, occurred_at desc);

create table if not exists reminders (
  id uuid primary key default gen_random_uuid(),
  tenant text not null,
  kind text not null check (kind in ('reminder','follow_up','renewal','bill','deadline','important_date')),
  title text not null,
  details text,
  due_at timestamptz not null,
  lead_days integer not null default 0,
  recurrence text not null default 'none' check (recurrence in ('none','daily','weekly','monthly','yearly')),
  contact_id uuid references contacts(id) on delete set null,
  amount numeric,
  condition text,
  status text not null default 'pending' check (status in ('pending','done','cancelled')),
  surfaced_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists reminders_tenant_due_idx on reminders(tenant, status, due_at);

create table if not exists watches (
  id uuid primary key default gen_random_uuid(),
  tenant text not null,
  kind text not null check (kind in ('price','page')),
  symbol text,
  url text,
  condition text not null check (condition in ('above','below','change_pct','contains','not_contains')),
  threshold numeric,
  text text,
  last_value text,
  last_checked_at timestamptz,
  triggered_at timestamptz,
  surfaced_at timestamptz,
  status text not null default 'active' check (status in ('active','triggered','cancelled'))
);
create index if not exists watches_tenant_idx on watches(tenant, status);

create table if not exists actions (
  id uuid primary key default gen_random_uuid(),
  tenant text not null,
  kind text not null,
  summary text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','approved','declined','executed','failed')),
  result jsonb,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists actions_tenant_status_idx on actions(tenant, status);

create table if not exists briefs (
  tenant text not null,
  day date not null,
  delivered_at timestamptz not null default now(),
  primary key (tenant, day)
);

create table if not exists market_snapshots (
  id serial primary key,
  taken_at timestamptz not null default now(),
  data jsonb not null
);
`;

let clientPromise: Promise<Sql> | undefined;

export async function db(): Promise<Sql> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set; see README");
  clientPromise ??= (async () => {
    const mod = (await import("postgres")) as any;
    const sql = mod.default(url, { prepare: false, max: 5 }) as Sql;
    await sql.unsafe(SCHEMA);
    return sql;
  })();
  try {
    return await clientPromise;
  } catch (error) {
    clientPromise = undefined;
    throw error;
  }
}

export function num(value: unknown): number {
  return value === null || value === undefined ? 0 : Number(value);
}

export function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : value ? new Date(String(value)).toISOString() : null;
}
