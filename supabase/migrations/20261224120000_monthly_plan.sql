-- Gastos fijos, avance de las metas y divisiones de acciones.

-- Los fijos se separan del resto en "En qué se va" y en el plan del día de cobro.
alter table public.categories add column is_fixed boolean not null default false;

update public.categories set is_fixed = true
 where type = 'expense'
   and lower(btrim(name)) in ('alquiler', 'servicios', 'internet / teléfono', 'suscripciones', 'seguros');

-- Lo que ya se pagó de una meta (una seña, una entrada). No sale de los
-- movimientos: nada dice a qué meta corresponde cada gasto.
alter table public.goals
  add column paid_amount numeric(14, 2) not null default 0,
  add constraint goals_paid_not_negative check (paid_amount >= 0);

-- Cada división aplicada. La fila es lo que impide aplicarla dos veces, que
-- multiplicaría las acciones de nuevo.
create table public.stock_splits (
  id           text primary key default gen_random_uuid()::text,
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  symbol       text not null,
  -- acciones nuevas por cada una vieja: 8 en un 8:1, 0.1 en un 1:10 inverso
  ratio        numeric(12, 6) not null,
  effective_on date not null,
  created_at   timestamptz not null default now(),
  constraint stock_splits_unique unique (user_id, symbol, effective_on),
  constraint stock_splits_symbol_shape check (symbol ~ '^[A-Z0-9^.-]{1,15}$'),
  constraint stock_splits_ratio check (ratio > 0 and ratio <= 1000 and ratio <> 1)
);

alter table public.stock_splits enable row level security;

create policy "own stock splits" on public.stock_splits
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.stock_splits from anon, authenticated;
grant select, insert on public.stock_splits to authenticated;

-- Pasa a valores posteriores a la división las operaciones anteriores a ella.
-- El total de cada una no cambia, así que no toca movimientos ni saldos.
create or replace function public.apply_stock_split(
  p_symbol       text,
  p_ratio        numeric,
  p_effective_on date
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  simbolo    text := upper(btrim(p_symbol));
  corregidas integer;
begin
  if p_effective_on > (now() at time zone 'America/Argentina/Buenos_Aires')::date then
    raise exception 'La división todavía no ocurrió' using errcode = 'check_violation';
  end if;

  insert into public.stock_splits (symbol, ratio, effective_on)
  values (simbolo, p_ratio, p_effective_on);

  update public.stock_trades
     set shares = round(shares * p_ratio, 8),
         price  = round(price / p_ratio, 4)
   where symbol = simbolo
     and user_id = (select auth.uid())
     and occurred_at < p_effective_on::timestamp at time zone 'America/Argentina/Buenos_Aires';
  get diagnostics corregidas = row_count;

  if corregidas = 0 then
    raise exception 'No hay operaciones de % anteriores a esa fecha', simbolo using errcode = 'no_data_found';
  end if;
  return corregidas;
exception
  when unique_violation then
    raise exception 'Esa división de % ya estaba aplicada', simbolo using errcode = 'unique_violation';
end $$;

revoke execute on function public.apply_stock_split(text, numeric, date) from public, anon;
grant execute on function public.apply_stock_split(text, numeric, date) to authenticated;
