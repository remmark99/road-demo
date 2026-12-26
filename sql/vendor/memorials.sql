-- Только реестр лицензий вендора. Права и подписанные файлы заказчиков не меняются.
insert into public.license_modules (key, label, sort_order)
values ('memorials', 'Мемориалы', 70)
on conflict (key) do nothing;
