-- 1-158: создание учётки в админ-панели не заводит профиль.
--
-- Причина: на auth.users нет триггера, вызывающего public.handle_new_user().
-- Маршрут app/api/admin/users/route.ts после auth.admin.createUser() делает
-- update(profiles).eq('id', …) — то есть ждёт строку, созданную триггером.
-- Строки нет: UPDATE попадает в 0 строк, ошибки не даёт, маршрут отвечает 200,
-- и снаружи это выглядит как успех. Учётка живёт только в auth.users: во вкладке
-- «Пользователи» её не видно, через панель не удаляется (404), войти — может.
--
-- Применение на стенде заказчика (только с явного согласия Vi — коммит миграции
-- её НЕ применяет и права применять не даёт):
--   ssh -o IdentitiesOnly=yes -i /opt/data/profiles/vi-coding/home/.ssh/hermes_face_det_kramer \
--     -p 2222 kramerki@192.168.205.125 \
--     'docker exec -i <db-container> psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -' \
--     < sql/admin_users_profile_trigger.sql
-- (<db-container> — имя из `docker ps --format '{{.Names}}' | grep supabase`; на этом
--  стенде исторически supabase-replica-db.)
-- Скрипт идемпотентен: повторный запуск ничего не ломает.

\echo ==BEFORE: нештатные триггеры на auth.users (пусто = триггера нет)==
select tgname from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'auth' and c.relname = 'users' and not t.tgisinternal;

\echo ==BEFORE: где живёт функция handle_new_user==
select n.nspname || '.' || p.proname from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where p.proname = 'handle_new_user';

begin;

-- A. Функция. Логика та же, что в базе (роль 'user', модули пустые — их затем
--    проставит маршрут панели), добавлен только on conflict: без него повторный
--    insert по тому же uuid падал бы.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.profiles (id, email, role, modules)
    values (new.id, new.email, 'user', '{}')
    on conflict (id) do nothing;
    return new;
end;
$$;

-- Триггер, которого не хватало.
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

commit;

-- B. Ремонт уже созданных учёток: в auth.users есть, профиля нет (замер 29.11.2026 —
--    16 таких учёток + matvey@vandalism.ru). Модули — операторские, ["stops"].
--    Если для этих людей набор другой, поменяйте массив до запуска.
insert into public.profiles (id, email, role, modules)
select u.id, u.email, 'user', array['stops']::text[]
  from auth.users u
 where not exists (select 1 from public.profiles p where p.id = u.id)
on conflict (id) do nothing;

\echo ==AFTER: триггер на auth.users==
select tgname from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'auth' and c.relname = 'users' and not t.tgisinternal;

\echo ==AFTER: учётки, которые всё ещё не видны в панели (ожидается 0 строк)==
select u.email from auth.users u
  left join public.profiles p on p.id = u.id
 where p is null;
