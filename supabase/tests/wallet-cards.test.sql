-- Tarjetas y bitácora de Wallet: RLS, vínculo a cuentas propias y upsert por
-- clave. Datos sintéticos; todo se revierte, incluso si falla.
begin;
create extension if not exists pgtap with schema extensions;
select extensions.plan(1);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('5a1e7c00-0000-4000-8000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','wallet-a@example.invalid','',now(),now(),now()),
 ('5a1e7c00-0000-4000-8000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','wallet-b@example.invalid','',now(),now(),now());
insert into public.accounts(id,user_id,name,currency,kind,initial_balance) values
 ('wallet-a-arq','5a1e7c00-0000-4000-8000-0000000000a1','ARQ','ARS','wallet',1000),
 ('wallet-b-own','5a1e7c00-0000-4000-8000-0000000000b2','Ajena','ARS','bank',1000);

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"5a1e7c00-0000-4000-8000-0000000000a1","role":"authenticated"}',true);
do $$
declare card public.wallet_cards; denied boolean := false;
begin
 -- user_id sale de la sesión, y el upsert por clave no pisa el vínculo.
 insert into public.wallet_cards(name, name_key, last_seen_at) values ('ARQ Visa','arq visa',now()) returning * into card;
 assert card.user_id = '5a1e7c00-0000-4000-8000-0000000000a1', 'user_id must default to the session user';
 update public.wallet_cards set account_id = 'wallet-a-arq' where id = card.id;
 insert into public.wallet_cards(name, name_key, last_seen_at) values ('ARQ VISA','arq visa',now())
   on conflict (user_id, name_key) do update set name = excluded.name, last_seen_at = excluded.last_seen_at
   returning * into card;
 assert card.account_id = 'wallet-a-arq', 'Upserting a seen card must keep its link';
 assert (select count(*) from public.wallet_cards) = 1, 'Same key must not duplicate the card';

 -- No se puede vincular una cuenta de otro usuario.
 begin
   update public.wallet_cards set account_id = 'wallet-b-own' where id = card.id;
 exception when foreign_key_violation then denied := true;
 end;
 assert denied, 'Linking another user''s account must fail';

 insert into public.wallet_events(status, card, amount_raw, amount, account_id, message)
   values ('registered','ARQ Visa','$ 1.500,00',1500,'wallet-a-arq','ok');

 -- La bitácora no se edita.
 denied := false;
 begin
   update public.wallet_events set message = 'otro';
 exception when insufficient_privilege then denied := true;
 end;
 assert denied, 'Events must be append-only';

 -- Borrar la cuenta deja la tarjeta sin vincular y el evento sin cuenta.
 delete from public.accounts where id = 'wallet-a-arq';
 assert (select account_id from public.wallet_cards where id = card.id) is null, 'Deleting the account must unlink the card';
 assert (select account_id from public.wallet_events limit 1) is null, 'Deleting the account must keep the event';

 -- Otro usuario no ve ni toca nada de esto.
 perform set_config('request.jwt.claims','{"sub":"5a1e7c00-0000-4000-8000-0000000000b2","role":"authenticated"}',true);
 assert (select count(*) from public.wallet_cards) = 0, 'Another user must not read cards';
 assert (select count(*) from public.wallet_events) = 0, 'Another user must not read events';
 update public.wallet_cards set name = 'robada';
 delete from public.wallet_cards;
 denied := false;
 begin
   insert into public.wallet_cards(user_id, name, name_key) values ('5a1e7c00-0000-4000-8000-0000000000a1','x','x');
 exception when insufficient_privilege then denied := true;
 end;
 assert denied, 'Another user must not insert cards for someone else';

 perform set_config('request.jwt.claims','{"sub":"5a1e7c00-0000-4000-8000-0000000000a1","role":"authenticated"}',true);
 assert (select name from public.wallet_cards where id = card.id) = 'ARQ VISA', 'Another user must not modify cards';
end $$;

select extensions.pass('wallet cards and events are private, linked only to own accounts, and the log is append-only');
select * from extensions.finish();
rollback;
