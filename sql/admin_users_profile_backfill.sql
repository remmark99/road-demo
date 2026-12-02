-- 1-158, часть B: ремонт учёток, у которых есть строка в auth.users, но нет профиля.
-- Вынесено отдельно от триггера (часть A, sql/admin_users_profile_trigger.sql):
-- это запись данных, а не DDL, применять по отдельному решению.
-- Замер на стенде 29.11.2026: 16 таких учёток (МКУ ДДТиЖКК 10 + ДГХ 6, заведены в №155)
-- плюс matvey@vandalism.ru.
-- Эффект: учётки появляются во вкладке «Пользователи», ими можно управлять
-- (роль, модули, удаление). На вход это не влияет — войти они могут и без профиля.
--
-- Применение на стенде заказчика (только с явного согласия Vi):
--   ssh -o IdentitiesOnly=yes -i /opt/data/profiles/vi-coding/home/.ssh/hermes_face_det_kramer \
--     -p 2222 kramerki@192.168.205.125 \
--     'docker exec -i <db-container> psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -' \
--     < sql/admin_users_profile_backfill.sql
-- Идемпотентно (on conflict do nothing).
-- B. Ремонт уже созданных учёток: в auth.users есть, профиля нет (замер 29.11.2026 —
--    16 таких учёток + matvey@vandalism.ru). Модули — операторские, ["stops"].
--    Если для этих людей набор другой, поменяйте массив до запуска.
insert into public.profiles (id, email, role, modules)
select u.id, u.email, 'user', array['stops']::text[]
  from auth.users u
 where not exists (select 1 from public.profiles p where p.id = u.id)
on conflict (id) do nothing;


\echo ==AFTER: учётки без профиля (ожидается 0 строк)==
select u.email from auth.users u left join public.profiles p on p.id = u.id where p is null;