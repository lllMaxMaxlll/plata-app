-- Pagos con Apple Wallet: las tarjetas que llegan del atajo de iOS, con qué
-- cuenta van, y la bitácora de cada llamada autenticada a /api/wallet.
--
-- Las dos tablas las escribe la ruta con la sesión del dueño (ver
-- lib/bot-session.ts), así que las RLS de siempre alcanzan: cada usuario ve y
-- toca sólo lo suyo.

-- ---------------------------------------------------------------------------
-- Tarjetas
-- ---------------------------------------------------------------------------

create table public.wallet_cards (
  id           text primary key default gen_random_uuid()::text,
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- el nombre tal como lo manda Wallet, para mostrarlo
  name         text not null,
  -- el mismo nombre normalizado (minúsculas, sin acentos ni espacios de más):
  -- lo calcula la app con normalizeText y es la clave para reconocer la tarjeta
  name_key     text not null,
  -- null: sin vincular, la ruta intenta por nombre
  account_id   text references public.accounts (id) on delete set null,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz,
  constraint wallet_cards_name_not_blank check (length(btrim(name)) between 1 and 120),
  constraint wallet_cards_key_not_blank check (length(name_key) between 1 and 120),
  constraint wallet_cards_unique_key unique (user_id, name_key)
);

create index wallet_cards_account_id_idx on public.wallet_cards (account_id);

-- ---------------------------------------------------------------------------
-- Bitácora de llamadas
-- ---------------------------------------------------------------------------

create type public.wallet_event_status as enum (
  'registered',        -- se registró el gasto
  'asked',             -- se preguntó la cuenta por Telegram
  'duplicate',         -- igual a uno de hace instantes: no se registró
  'refund',            -- importe negativo: se ignoró
  'foreign',           -- otra moneda: no se registró
  'currency_mismatch', -- la moneda no es la de la cuenta
  'invalid',           -- no llegó un importe que se pueda leer
  'no_account',        -- no se encontró la cuenta y no se pudo preguntar
  'failed'             -- el RPC o algo del servidor falló
);

create table public.wallet_events (
  id             text primary key default gen_random_uuid()::text,
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  received_at    timestamptz not null default now(),
  status         public.wallet_event_status not null,
  card           text,
  merchant       text,
  -- el importe tal como llegó, y el leído si se pudo
  amount_raw     text,
  amount         numeric(14, 2),
  account_id     text references public.accounts (id) on delete set null,
  transaction_id text references public.transactions (id) on delete set null,
  -- la frase que se le respondió al atajo
  message        text,
  constraint wallet_events_lengths check (
    coalesce(length(card), 0) <= 200 and coalesce(length(merchant), 0) <= 200
    and coalesce(length(amount_raw), 0) <= 100 and coalesce(length(message), 0) <= 1000
  )
);

create index wallet_events_user_received_idx on public.wallet_events (user_id, received_at desc);
create index wallet_events_account_id_idx on public.wallet_events (account_id);
create index wallet_events_transaction_id_idx on public.wallet_events (transaction_id);

-- ---------------------------------------------------------------------------
-- RLS y permisos
-- ---------------------------------------------------------------------------

alter table public.wallet_cards  enable row level security;
alter table public.wallet_events enable row level security;

create policy "own wallet cards" on public.wallet_cards
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "own wallet events" on public.wallet_events
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Una cuenta ajena no se puede vincular: la FK sola no lo impide, porque
-- verifica que la cuenta exista, no de quién es.
create or replace function public.wallet_account_is_own()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.account_id is not null and not exists (
    select 1 from public.accounts where id = new.account_id and user_id = new.user_id
  ) then
    raise exception 'La cuenta no existe' using errcode = 'foreign_key_violation';
  end if;
  return new;
end $$;

create trigger wallet_cards_account_is_own
  before insert or update of account_id on public.wallet_cards
  for each row execute function public.wallet_account_is_own();

create trigger wallet_events_account_is_own
  before insert or update of account_id on public.wallet_events
  for each row execute function public.wallet_account_is_own();

-- Los permisos quedan explícitos en los dos sentidos: según el proyecto, las
-- tablas nuevas pueden nacer sin exponer o con todo concedido por default.
revoke all on public.wallet_cards, public.wallet_events from anon, authenticated;
grant select, insert, update, delete on public.wallet_cards to authenticated;
-- La bitácora no se edita: se agrega y se lee (y se borra entera con el usuario).
grant select, insert on public.wallet_events to authenticated;
