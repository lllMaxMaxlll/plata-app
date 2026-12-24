-- Divisiones de acciones, gastos fijos y avance de metas. Datos sintéticos;
-- todo se revierte, incluso si falla.
begin;
create extension if not exists pgtap with schema extensions;
select extensions.plan(1);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('5b110000-0000-4000-8000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','plan-a@example.invalid','',now(),now(),now()),
 ('5b110000-0000-4000-8000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','plan-b@example.invalid','',now(),now(),now());
insert into public.accounts(id,user_id,name,currency,kind,initial_balance) values
 ('plan-usd','5b110000-0000-4000-8000-0000000000a1','USD test','USD','wallet',500);
insert into public.stock_trades(id,user_id,symbol,side,shares,price,occurred_at,account_id) values
 ('plan-antes','5b110000-0000-4000-8000-0000000000a1','SNDK','buy',0.07355957,1345.18,'2026-10-15T15:00:00Z','plan-usd'),
 -- 19/11 a las 23:30 en Argentina: todavía es antes
 ('plan-borde','5b110000-0000-4000-8000-0000000000a1','SNDK','buy',1,80,'2026-11-20T02:30:00Z','plan-usd'),
 ('plan-despues','5b110000-0000-4000-8000-0000000000a1','SNDK','buy',1.38434432,71.51,'2026-11-25T15:00:00Z','plan-usd'),
 ('plan-otra','5b110000-0000-4000-8000-0000000000a1','INTC','buy',2,50,'2026-10-15T15:00:00Z','plan-usd'),
 ('plan-ajena','5b110000-0000-4000-8000-0000000000b2','SNDK','buy',1,1000,'2026-10-15T15:00:00Z',null);

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"5b110000-0000-4000-8000-0000000000a1","role":"authenticated"}',true);
do $$
declare denied boolean;
begin
  assert public.apply_stock_split(' sndk ', 8, '2026-11-20') = 2, 'dos operaciones anteriores';
  assert (select shares = 0.58847656 and abs(shares * price - 98.95) < 0.01 from public.stock_trades where id='plan-antes'), 'multiplica acciones y conserva el total';
  assert (select shares = 8 and price = 10 from public.stock_trades where id='plan-borde'), 'el corte es a medianoche de Argentina';
  assert (select shares = 1.38434432 and price = 71.51 from public.stock_trades where id='plan-despues'), 'las posteriores no cambian';
  assert (select shares = 2 from public.stock_trades where id='plan-otra'), 'otra acción no cambia';

  denied := false;
  begin perform public.apply_stock_split('SNDK', 8, '2026-11-20');
  exception when unique_violation then denied := true; end;
  assert denied, 'No se aplica dos veces';
  assert (select shares = 8 from public.stock_trades where id='plan-borde'), 'el segundo intento no toca nada';

  denied := false;
  begin perform public.apply_stock_split('AAPL', 4, '2026-11-20');
  exception when no_data_found then denied := true; end;
  assert denied, 'Sin operaciones anteriores avisa';
  assert not exists (select 1 from public.stock_splits where symbol='AAPL'), 'y no queda anotada';

  denied := false;
  begin perform public.apply_stock_split('INTC', 2, current_date + 5);
  exception when check_violation then denied := true; end;
  assert denied, 'No se aplica una división futura';

  insert into public.goals(user_id,name,amount,currency,kind,priority,paid_amount)
    values ('5b110000-0000-4000-8000-0000000000a1','Viaje',1200,'USD','purchase',1,620);
  denied := false;
  begin update public.goals set paid_amount = -1;
  exception when check_violation then denied := true; end;
  assert denied, 'Lo pagado no puede ser negativo';
end $$;

reset role;
do $$ begin
  assert (select shares = 1 and price = 1000 from public.stock_trades where id='plan-ajena'), 'no toca lo de otro usuario';
  assert not has_table_privilege('anon','public.stock_splits','select'), 'anon no lee divisiones';
  assert not has_function_privilege('anon','public.apply_stock_split(text,numeric,date)','execute'), 'anon no aplica divisiones';
end $$;
select extensions.pass('plan del mes');
select * from extensions.finish();
rollback;
