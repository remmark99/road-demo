### Пакетное управление остановками (1-180)

На действующей базе с квотой и журналом владелец применяет `batch_stop_scope.up.sql`, затем `stop_activation_audit.sql` до обновления фронтенда. Откат после завершения переключения и возврата фронтенда — `stop_activation_audit.down.sql`, затем `batch_stop_scope.down.sql`. Подробности в docs/batch-stop-scope.md.

# База платформы и порядок изменений

В этом каталоге лежат изменения БД заказчика. Реестр лицензий разворачивается отдельно по инструкции в `bus_stop_analytics/licensing/sql`. Деплой фронта сам SQL не выполняет.

## Чистая установка

**Восстановить всю платформу из этих файлов пока невозможно.** В каталоге нет полной исходной схемы `profiles`, `bus_stops`, `alerts`, `controller_alerts` и их прав. Старый `cameras_schema.sql` удаляет таблицу, содержит демоданные и не создаёт нужные сегодня `module` и `bus_stop_id`. Запуск всех файлов по алфавиту опасен.

Для воспроизводимой установки нужен согласованный снимок схемы без рабочих данных и секретов. Зафиксировать версии PostgreSQL, Supabase и PostGIS, роли, расширения, функции, триггеры, RLS и гранты. На пустой тестовой БД восстановить снимок с остановкой при первой ошибке. Проверить права anon, authenticated и service_role, загрузку карты, доступ к камерам и изоляцию модулей. Только после этого зафиксировать проверенный снимок как базовую версию и отметить в журнале уже вошедшие изменения.

Следующие изменения схемы хранить в **sql/migrations/YYYYMMDD_NN_name.sql**. Для каждого записывать версию, контрольную сумму, дату применения и результат в журнал БД. Проверять в CI два пути — чистую установку и обновление с предыдущей версии. Журнал и установка с нуля пока не реализованы. Файлы ниже нельзя автоматически запускать повторно после восстановления снимка.

## Карта существующих файлов

Порядок слева направо внутри строки отражает зависимости или рекомендуемую последовательность проверки. Строки не образуют общий скрипт установки. Для каждого изменения сначала проверить, что оно ещё требуется в целевой базе.

| Область | Файлы | Условия |
|---|---|---|
| Профили и администрирование | `admin_users_profile_trigger.sql`, `profile_contact_fields.sql`, `profiles_report_prompt.sql`, `admin_audit_log.sql` | Supabase Auth, profiles |
| Ассистент | `assistant_conversations.sql`, `assistant_usage.sql`, `report_schedules_schema.sql` | Пользователи, роли, настройки отчётов |
| Оборудование | `stop_equipment_flag_migration.sql` → `map_inventory_history.sql` | Сначала has_controller, нужны cameras и bus_stops с геометрией |
| Состояние оборудования | `equipment_monitoring_schema.sql`, `stop_controller_credentials_schema.sql` | Проверить закрытый доступ к учётным данным |
| Датчики | `stop_sensor_states_schema.sql`, `stop_sensor_history_schema.sql`, `stop_condition_windows_schema.sql`, `stop_load_hourly_schema.sql` | Проверить таблицы источников и функции агрегации |
| Доступ к остановкам | `signed_stop_scope.sql` | Проверить состав оборудования и процедуру привязки лицензии |
| Транспорт | `smart_transport_stops_schema.sql` → `smart_transport_merge_schema.sql` | Нужен основной справочник остановок |
| Районы | `districts_2gis_import.sql` → `stop_district_assignment.sql` | Отдельный импорт данных, PostGIS и проверка SRID |
| Камеры и события | `alerts_migration.sql` → `bin_episodes_migration.sql` → `bin_first_clear_evidence_migration.sql` → `bin_episode_confidence_migration.sql` | Уже существует alerts. Проверить актуальную версию RPC |
| Двери и предметы | `door_episodes_migration.sql`, `abandoned_episodes_migration.sql` | После базовых событий и представления эпизодов урн |
| Человек | `lying_person_episodes_migration.sql` → `lying_person_closed_image_migration.sql` | Предварительная проверка по заголовкам файлов |
| Контроллеры | `controller_alerts_bus_stop_migration.sql` → `incident_event_type_migration.sql`, `glass_episodes_migration.sql`, `temperature_episodes_migration.sql` | Уже существуют controller_alerts и bus_stops |
| Настройки | `pipeline_settings_schema.sql` | Согласовать с версией обработчиков |
| Тепловая карта | `map_stop_heatmap.sql` → `map_stop_heatmap_provision.sql` → `map_stop_occupancy_heatmap_v2.sql` | Следовать [инструкции](map_stop_heatmap_rollout.md), нужны внешние привязки |
| Уведомления | `notifications_schema.sql` → `notifications_activate.sql` | Включение только после настройки сервисов и Vault. `notifications_deactivate.sql` отключает доставку |
| Обслуживание | `notification_deliveries_user_index.psql`, `customer125_pending_ttl.sql` | Отдельные операции. Индекс через psql вне транзакции. TTL только для согласованного инстанса |
| Вне установки | `cameras_schema.sql`, `business_queries.sql` | Устаревший пример и аналитические запросы |
| Данные объекта | `sites/surgut/memorial-cameras.sql` | Только Сургут, после проверки схемы и ретрансляции через MediaMTX на 192 |

## Мемориал в Сургуте

1. Убедиться, что есть актуальная таблица cameras с уникальным camera_index, полями module, bus_stop_id и hls_url. Проверить, что адреса потоков скрыты от неавторизованных клиентов. Проверить плейлисты и сегменты всех трёх камер через маршруты /memorial300001/…–/memorial300003/… текущего сайта. Анонимный запрос должен получить отказ.
2. Запустить `psql -X -v ON_ERROR_STOP=1 -f sql/sites/surgut/memorial-cameras.sql` только на согласованной базе. Один атомарный блок добавляет три ракурса с индексами 300001–300003. При конфликте операция отменяется. Координаты относятся к объекту. Для другой площадки данные не применять.
3. Проверить выдачу через camera-inventory со старой и новой подписанной лицензией и с разными профилями. Убедиться, что на карте одна точка, первой открывается стела, переключаются все три камеры. Для уже зарегистрированных на 192 камер повторное применение не требуется. События memorial_intrusion и memorial_vandalism используют стандартную таблицу alerts и триггер уведомлений. Не назначать модулю пути /video/cam… зарезервированного реестра остановок.
4. Для отката убрать право из профилей, вернуть согласованный ключ вместе с соответствующей привязкой остановок и сверить инвентарь с исходным снимком. Удалять только добавленные при установке строки после проверки ссылок из истории.
