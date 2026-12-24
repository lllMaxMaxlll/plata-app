-- Movimientos que llegan por correo (ARQ, Uber, BusPlus, BBVA).
--
-- Los lee de Thunderbird un agente que corre en la notebook y los manda a
-- /api/mail. Cada correo deja una fila acá, y esa fila cumple dos funciones:
--
--   1. Es la clave de idempotencia: el mismo correo mandado dos veces choca con
--      `mail_movements_unique_external` y no vuelve a registrarse.
--   2. Es el estado de la pregunta de Telegram: mientras está `pending` falta
--      que elijas qué fue. El botón trae el id de la fila, así que no hace falta
--      reconstruir nada a partir del texto del mensaje.

create type public.mail_movement_kind as enum (
  'transfer', -- salió plata hacia otra cuenta propia, no se sabe cuál
  'expense',  -- un gasto con comercio conocido
  'income'    -- entró plata, hay que decir de qué
);

create type public.mail_movement_status as enum ('pending', 'registered', 'ignored');

create table public.mail_movements (
  -- corto a propósito: viaja en el callback_data de Telegram, que admite 64
  -- bytes, junto con el id de una cuenta (hasta 36)
  id             text primary key default substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  external_id    text not null,
  source         text not null,
  kind           public.mail_movement_kind not null,
  status         public.mail_movement_status not null default 'pending',
  amount         numeric(14, 2) not null,
  currency       public.currency not null,
  occurred_at    timestamptz not null,
  note           text,
  -- la cuenta que se deduce del correo; null si hay que preguntarla
  account_id     text references public.accounts (id) on delete set null,
  category       text,
  transaction_id text references public.transactions (id) on delete set null,
  -- null: todavía no se pudo preguntar por Telegram
  asked_at       timestamptz,
  created_at     timestamptz not null default now(),
  constraint mail_movements_unique_external unique (user_id, external_id),
  constraint mail_movements_amount_positive check (amount > 0),
  constraint mail_movements_lengths check (
    length(external_id) between 1 and 300 and length(source) between 1 and 40
    and coalesce(length(note), 0) <= 200 and coalesce(length(category), 0) <= 100
  )
);

create index mail_movements_pending_idx on public.mail_movements (user_id, occurred_at)
  where status = 'pending';
create index mail_movements_account_id_idx on public.mail_movements (account_id);
create index mail_movements_transaction_id_idx on public.mail_movements (transaction_id);

alter table public.mail_movements enable row level security;

create policy "own mail movements" on public.mail_movements
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.mail_movements from anon, authenticated;
grant select, insert, update on public.mail_movements to authenticated;

-- Registra un movimiento pendiente y lo marca, todo en la misma transacción.
--
-- El `for update` serializa los toques: si tocás dos botones seguidos, el
-- segundo encuentra la fila ya resuelta y falla en vez de cargar dos veces. Si
-- `create_transaction` falla (saldo insuficiente), se deshace todo y la fila
-- sigue pendiente.
create or replace function public.resolve_mail_movement(
  p_id            text,
  p_type          public.transaction_type,
  p_account_id    text,
  p_category      text,
  p_to_account_id text default null
)
returns public.transactions
language plpgsql
security invoker
set search_path = ''
as $$
declare
  movimiento public.mail_movements;
  origen     public.accounts;
  destino    public.accounts;
  nueva      public.transactions;
begin
  select * into movimiento from public.mail_movements where id = p_id for update;
  if not found then
    raise exception 'Ese movimiento ya no existe' using errcode = 'no_data_found';
  end if;
  if movimiento.status <> 'pending' then
    raise exception 'Ese movimiento ya estaba resuelto' using errcode = 'unique_violation';
  end if;

  select * into origen from public.accounts where id = p_account_id;
  if not found then
    raise exception 'La cuenta no existe' using errcode = 'no_data_found';
  end if;
  if origen.currency <> movimiento.currency then
    raise exception 'El movimiento es en % y "%" es en %',
      movimiento.currency, origen.name, origen.currency using errcode = 'check_violation';
  end if;

  if p_type = 'transfer' then
    select * into destino from public.accounts where id = p_to_account_id;
    if not found or destino.id = origen.id then
      raise exception 'La cuenta de destino no es válida' using errcode = 'check_violation';
    end if;
    -- Entre monedas hace falta el tipo de cambio, que el correo no trae.
    if destino.currency <> movimiento.currency then
      raise exception 'La cuenta de destino es en otra moneda' using errcode = 'check_violation';
    end if;
  end if;

  nueva := public.create_transaction(
    p_type          => p_type,
    p_amount        => movimiento.amount,
    p_account_id    => p_account_id,
    p_category      => p_category,
    p_occurred_at   => movimiento.occurred_at,
    p_to_account_id => case when p_type = 'transfer' then p_to_account_id end,
    p_note          => movimiento.note
  );

  update public.mail_movements
     set status = 'registered', transaction_id = nueva.id, account_id = p_account_id,
         category = p_category
   where id = p_id;

  return nueva;
end $$;

revoke all on function public.resolve_mail_movement(text, public.transaction_type, text, text, text) from public, anon;
grant execute on function public.resolve_mail_movement(text, public.transaction_type, text, text, text) to authenticated;
