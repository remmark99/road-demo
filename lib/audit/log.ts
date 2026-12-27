import type { SupabaseClient } from '@supabase/supabase-js'

// Журнал действий администратора: таблица sql/admin_audit_log.sql.
// Пишется только приложением (service role) с админских маршрутов — прямые
// правки в БД в журнал не попадают (для них в задаче предусмотрен триггер).
export type AuditAction =
    | 'user.create'
    | 'user.update'
    | 'user.delete'
    | 'user.password_reset'
    | 'setting.update'
    | 'setting.reset'
    | 'stop.activation'

export type AuditEntry = {
    action: AuditAction
    objectType: 'user' | 'setting' | 'stop'
    objectId?: string | null
    objectLabel?: string | null
    details?: Record<string, unknown>
    result?: 'success' | 'error'
    error?: string | null
    actor: { id: string | null; email?: string | null }
    request?: Request
}

/**
 * Строка журнала. Отдельная чистая функция — её проверяет tests/admin-audit-log.test.cjs
 * без БД и без маршрутов.
 */
export function auditRow(entry: AuditEntry) {
    return {
        actor_id: entry.actor.id,
        actor_email: entry.actor.email ?? null,
        action: entry.action,
        object_type: entry.objectType,
        object_id: entry.objectId ?? null,
        object_label: entry.objectLabel ?? null,
        details: entry.details ?? {},
        result: entry.result ?? 'success',
        error: entry.error ?? null,
        ip: clientIp(entry.request),
        user_agent: entry.request?.headers?.get?.('user-agent') ?? null,
    }
}

// Админка стоит за Traefik, поэтому реальный адрес оператора — первый в
// x-forwarded-for. Непохожее на адрес значение отбрасываем: колонка inet его не
// примет, а терять из-за этого всю запись журнала нельзя.
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/
const IPV6 = /^[0-9a-fA-F]{0,4}(:[0-9a-fA-F]{0,4}){2,7}$/

export function clientIp(request?: Request): string | null {
    const first = request?.headers?.get?.('x-forwarded-for')?.split(',')[0]?.trim()
    if (!first) return null
    if (IPV4.test(first)) return first.split('.').every((part) => Number(part) <= 255) ? first : null
    return IPV6.test(first) && first.includes(':') ? first : null
}

// Текст отказа из NextResponse: в журнал попадает та же формулировка, что увидел
// администратор, — менять сами отказы ради журнала не нужно.
export async function denialMessage(response: Response): Promise<string | null> {
    try {
        const body = await response.clone().json()
        return typeof body?.error === 'string' ? body.error : null
    } catch {
        return null
    }
}

/**
 * Записать действие в журнал. Само действие журнал ломать не должен: ошибку
 * записи (в том числе отсутствующую таблицу) только печатаем.
 */
export async function writeAudit(supabase: SupabaseClient, entry: AuditEntry): Promise<void> {
    try {
        const { error } = await supabase.from('admin_audit_log').insert(auditRow(entry))
        if (error) console.error('Admin audit log write failed', error)
    } catch (error) {
        console.error('Admin audit log write failed', error)
    }
}
