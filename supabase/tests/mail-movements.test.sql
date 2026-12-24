-- Movimientos por correo: idempotencia, resolución atómica y RLS. Datos
-- sintéticos; todo se revierte, incluso si falla.
begin;
create extension if not exists pgtap with schema extensions;
select extensions.plan(1);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('3a110000-0000-4000-8000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','mail-a@example.invalid','',now(),now(),now()),
 ('3a110000-0000-4000-8000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','mail-b@example.invalid','',now(),now(),now());
insert into public.accounts(id,user_id,name,currency,kind,initial_balance) values
 ('mail-arq','3a110000-0000-4000-8000-0000000000a1','ARQ test','ARS','wallet',1000),
 ('mail-mp','3a110000-0000-4000-8000-0000000000a1','MP test','ARS','wallet',0),
 ('mail-usd','3a110000-0000-4000-8000-0000000000a1','USD test','USD','wallet',50);

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"3a110000-0000-4000-8000-0000000000a1","role":"authenticated"}',true);
do $$
declare
  m public.mail_movements; t public.transactions; denied boolean;
begin
  insert into public.mail_movements(external_id, source, kind, amount, currency, occurred_at, account_id)
    values ('<1>','arq','transfer',400,'ARS','2026-12-22T12:35:00Z','mail-arq') returning * into m;
  assert m.id ~ '^[0-9a-f]{12}$', 'El id tiene que entrar en el callback de Telegram';

  -- El mismo correo dos veces.
  denied := false;
  begin
    insert into public.mail_movements(external_id, source, kind, amount, currency, occurred_at)
      values ('<1>','arq','transfer',400,'ARS',now());
  exception when unique_violation then denied := true; end;
  assert denied, 'El mismo correo no puede entrar dos veces';

  -- Destinos inválidos: la misma cuenta y otra moneda.
  denied := false;
  begin perform public.resolve_mail_movement(m.id,'transfer','mail-arq','Transferencia','mail-arq');
  exception when check_violation then denied := true; end;
  assert denied, 'No se puede transferir a la misma cuenta';
  denied := false;
  begin perform public.resolve_mail_movement(m.id,'transfer','mail-arq','Transferencia','mail-usd');
  exception when check_violation then denied := true; end;
  assert denied, 'No se puede transferir a otra moneda sin tipo de cambio';

  t := public.resolve_mail_movement(m.id,'transfer','mail-arq','Transferencia','mail-mp');
  assert t.occurred_at = '2026-12-22T12:35:00Z', 'Tiene que quedar con la fecha del correo';
  assert (select balance from public.account_balances where id='mail-arq') = 600, 'saldo origen';
  assert (select balance from public.account_balances where id='mail-mp') = 400, 'saldo destino';
  assert (select status = 'registered' and transaction_id = t.id from public.mail_movements where id = m.id), 'tiene que quedar marcado';

  -- Segundo toque.
  denied := false;
  begin perform public.resolve_mail_movement(m.id,'expense','mail-arq','Comida');
  exception when unique_violation then denied := true; end;
  assert denied, 'Un movimiento resuelto no se registra otra vez';
  assert (select count(*) from public.transactions) = 1, 'una sola transacción';

  -- Saldo insuficiente: se deshace y sigue pendiente.
  insert into public.mail_movements(external_id, source, kind, amount, currency, occurred_at, account_id)
    values ('<2>','uber','expense',9999,'ARS',now(),'mail-mp') returning * into m;
  denied := false;
  begin perform public.resolve_mail_movement(m.id,'expense','mail-mp','Transporte');
  exception when check_violation then denied := true; end;
  assert denied, 'Sin saldo no se registra';
  assert (select status from public.mail_movements where id = m.id) = 'pending', 'tiene que seguir pendiente';
  assert (select count(*) from public.transactions) = 1, 'no puede quedar la transacción';

  -- Otro usuario no ve ni resuelve nada de esto.
  perform set_config('request.jwt.claims','{"sub":"3a110000-0000-4000-8000-0000000000b2","role":"authenticated"}',true);
  assert (select count(*) from public.mail_movements) = 0, 'Otro usuario no puede leerlos';
  denied := false;
  begin perform public.resolve_mail_movement(m.id,'expense','mail-mp','Transporte');
  exception when no_data_found then denied := true; end;
  assert denied, 'Otro usuario no puede resolverlos';
end $$;
reset role;
select extensions.pass('mail movements');
select * from extensions.finish();
rollback;
