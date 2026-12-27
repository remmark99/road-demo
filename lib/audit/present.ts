import { MODULE_LABELS } from '@/lib/license-modules'
import type { Sheet } from '@/lib/exports/xlsx'
import type { AuditAction } from './log'

export type AuditLogRow = {
    id: number
    created_at: string
    actor_id: string | null
    actor_email: string | null
    action: AuditAction | string
    object_type: 'user' | 'setting' | string
    object_id: string | null
    object_label: string | null
    details: Record<string, unknown> | null
    result: 'success' | 'error'
    error: string | null
    source: string
    ip: string | null
    user_agent: string | null
}

export const AUDIT_ACTIONS: readonly AuditAction[] = [
    'user.create',
    'user.update',
    'user.delete',
    'user.password_reset',
    'setting.update',
    'setting.reset',
    'stop.activation',
]

export const AUDIT_ACTION_LABELS: Record<string, string> = {
    'user.create': 'Создание пользователя',
    'user.update': 'Изменение пользователя',
    'user.delete': 'Удаление пользователя',
    'user.password_reset': 'Сброс пароля пользователя',
    'setting.update': 'Изменение параметра',
    'stop.activation': 'Изменение состава остановок',
    'setting.reset': 'Сброс параметра',
}

export const AUDIT_OBJECT_TYPE_LABELS: Record<string, string> = {
    user: 'Пользователь',
    setting: 'Параметр анализа',
    stop: 'Остановки',
}

const ROLE_LABELS: Record<string, string> = {
    admin: 'Администратор',
    user: 'Пользователь',
}

export interface AuditLogFilters {
    page: number
    pageSize: number
    from: string
    to: string
    fromInclusive: string | null
    toExclusive: string | null
    actor: string
    email: string
    action: string
    objectType: string
    object: string
    result: string
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function parseSurgurtDayBounds(from: string, to: string): { fromInclusive: string | null; toExclusive: string | null } {
    let fromInclusive: string | null = null
    let toExclusive: string | null = null

    if (from) {
        if (!DATE_RE.test(from)) throw new Error('Некорректная начальная дата')
        const ms = Date.parse(`${from}T00:00:00+05:00`)
        if (!Number.isFinite(ms)) throw new Error('Некорректная начальная дата')
        fromInclusive = new Date(ms).toISOString()
    }
    if (to) {
        if (!DATE_RE.test(to)) throw new Error('Некорректная конечная дата')
        const ms = Date.parse(`${to}T00:00:00+05:00`)
        if (!Number.isFinite(ms)) throw new Error('Некорректная конечная дата')
        toExclusive = new Date(ms + 24 * 60 * 60 * 1000).toISOString()
    }
    if (fromInclusive && toExclusive && Date.parse(fromInclusive) >= Date.parse(toExclusive)) {
        throw new Error('Дата начала позже даты окончания')
    }
    return { fromInclusive, toExclusive }
}

/** Очищает подстроку поиска от символов, ломающих PostgREST .or()/.ilike(). */
export function sanitizeSearchToken(value: string | null | undefined): string {
    if (!value) return ''
    return value
        .trim()
        .slice(0, 120)
        .replace(/[%,()'"\\]/g, '')
        .trim()
}

export function parseAuditLogFilters(params: { get(name: string): string | null }): AuditLogFilters {
    const rawPage = Number(params.get('page') ?? '0')
    const rawPageSize = Number(params.get('pageSize') ?? '25')
    const page = Number.isInteger(rawPage) && rawPage >= 0 ? rawPage : 0
    const pageSize = Number.isInteger(rawPageSize) && rawPageSize >= 1 && rawPageSize <= 100 ? rawPageSize : 25

    const from = (params.get('from') ?? '').trim()
    const to = (params.get('to') ?? '').trim()
    const { fromInclusive, toExclusive } = parseSurgurtDayBounds(from, to)

    const actor = (params.get('actor') ?? '').trim().slice(0, 160)
    const email = sanitizeSearchToken(params.get('email'))
    const action = (params.get('action') ?? '').trim()
    if (action && !(AUDIT_ACTIONS as readonly string[]).includes(action)) {
        throw new Error('Неизвестный тип действия')
    }

    const objectType = (params.get('objectType') ?? '').trim()
    if (objectType && objectType !== 'user' && objectType !== 'setting' && objectType !== 'stop') {
        throw new Error('Неизвестный тип объекта')
    }

    const object = sanitizeSearchToken(params.get('object'))
    const result = (params.get('result') ?? '').trim()
    if (result && result !== 'success' && result !== 'error') {
        throw new Error('Неизвестный фильтр результата')
    }

    return {
        page,
        pageSize,
        from,
        to,
        fromInclusive,
        toExclusive,
        actor,
        email,
        action,
        objectType,
        object,
        result,
    }
}

export function formatAuditTimeLocal(iso: string | null | undefined): string {
    const ms = iso ? Date.parse(iso) : NaN
    if (!Number.isFinite(ms)) return '—'
    // Сургут — Asia/Yekaterinburg (UTC+5 без сезонного перевода).
    const shifted = new Date(ms + 5 * 3600_000).toISOString()
    const [datePart, timePart] = shifted.slice(0, 19).split('T')
    const [y, m, d] = datePart.split('-')
    return `${d}.${m}.${y} ${timePart}`
}

export function formatAuditTimeUtc(iso: string | null | undefined): string {
    const ms = iso ? Date.parse(iso) : NaN
    if (!Number.isFinite(ms)) return '—'
    return `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`
}

function formatScalar(value: unknown): string {
    if (value === null || value === undefined) return '—'
    if (typeof value === 'boolean') return value ? 'Вкл' : 'Выкл'
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—'
    if (typeof value === 'string') return value || '""'
    if (Array.isArray(value)) return value.length ? value.map(formatScalar).join(', ') : 'нет'
    return JSON.stringify(value)
}

function formatModules(modules: unknown): string {
    if (!Array.isArray(modules)) return '—'
    if (modules.length === 0) return 'нет модулей'
    return modules
        .map((m) => (typeof m === 'string' ? MODULE_LABELS[m] ?? m : String(m)))
        .join(', ')
}

function formatUserState(state: unknown): string {
    if (!state || typeof state !== 'object') return '—'
    const record = state as Record<string, unknown>
    const parts: string[] = []
    if (typeof record.role === 'string' && record.role) {
        parts.push(`Роль: ${ROLE_LABELS[record.role] ?? record.role}`)
    }
    if ('modules' in record) {
        parts.push(`Модули: ${formatModules(record.modules)}`)
    }
    if (parts.length === 0 && typeof record.email === 'string') {
        parts.push(record.email)
    }
    return parts.join('; ') || '—'
}

function formatSettingSnapshot(snapshot: unknown): string {
    if (!snapshot || typeof snapshot !== 'object') return '—'
    const record = snapshot as Record<string, unknown>
    if (record.source === 'env-default') return 'По умолчанию (.env)'
    return formatScalar(record.value)
}

export interface FormattedAuditChange {
    before: string
    after: string
    summary: string
}

export function formatAuditChange(row: Pick<AuditLogRow, 'action' | 'object_type' | 'details' | 'result'>): FormattedAuditChange {
    const details = (row.details && typeof row.details === 'object' ? row.details : {}) as Record<string, unknown>

    if (row.action === 'stop.activation') {
        const ids = (v: unknown) => Array.isArray(v) ? v.join(', ') || 'нет' : '—'
        const snapshot = (v: unknown) => {
            const state = v as { revision?: number; active_stop_ids?: number[]; pending_stop_id?: number } | null
            return `Ревизия ${state?.revision ?? '—'} · Активны ${ids(state?.active_stop_ids)}` +
                (state?.pending_stop_id ? ` · Ожидает включения №${state.pending_stop_id}` : '')
        }
        const summary = `Отключены — ${ids(details.disabled)}. Включены — ${ids(details.enabled)}`
        const pending = Array.isArray(details.pending_ids) && details.pending_ids.length
            ? ` · Ожидают подключения — ${ids(details.pending_ids)}` : ''
        return { before: snapshot(details.before), after: snapshot(details.after), summary: summary + pending }
    }

    if (row.object_type === 'setting' || row.action.startsWith('setting.')) {
        const hasBefore = 'before' in details && details.before !== undefined
        const before = hasBefore ? formatSettingSnapshot(details.before) : '—'

        if (row.action === 'setting.reset') {
            const after = row.result === 'success' ? 'Сброс к .env' : 'Не сброшено'
            return { before, after, summary: hasBefore ? `${before} → ${after}` : after }
        }

        if ('after' in details && details.after && typeof details.after === 'object') {
            const after = formatScalar((details.after as Record<string, unknown>).value)
            return { before, after, summary: `${before} → ${after}` }
        }

        if ('value' in details) {
            const attempted = `Попытка: ${formatScalar(details.value)}`
            return { before, after: attempted, summary: hasBefore ? `${before} → ${attempted}` : attempted }
        }

        return { before, after: '—', summary: before !== '—' ? before : 'Без изменений' }
    }

    if (row.action === 'user.create') {
        const before = 'Не существовал'
        if (details.after && typeof details.after === 'object') {
            const after = formatUserState(details.after)
            return { before, after, summary: after }
        }
        if ('requested_modules' in details || 'role' in details) {
            const requested = formatUserState({
                role: details.role,
                modules: details.requested_modules,
            })
            return { before, after: `Запрошено (${requested})`, summary: `Запрошено: ${requested}` }
        }
        return { before, after: '—', summary: 'Попытка создания' }
    }

    if (row.action === 'user.delete') {
        const before = details.before ? formatUserState(details.before) : '—'
        const after = row.result === 'success' ? 'Удалён' : 'Не удалён'
        return { before, after, summary: before !== '—' ? `${before} → ${after}` : after }
    }

    if (row.action === 'user.password_reset') {
        const before = 'Старый пароль (скрыт)'
        const after = row.result === 'success' ? 'Задан новый пароль' : 'Не изменён'
        return { before, after, summary: after }
    }

    // user.update и прочие действия над аккаунтом
    const before = details.before ? formatUserState(details.before) : '—'
    if (details.after) {
        const after = formatUserState(details.after)
        return { before, after, summary: `${before} → ${after}` }
    }
    if ('requested_modules' in details) {
        const attempted = `Попытка: Модули: ${formatModules(details.requested_modules)}`
        return { before, after: attempted, summary: before !== '—' ? `${before} → ${attempted}` : attempted }
    }
    return { before, after: '—', summary: before }
}

export function formatAuditObject(row: Pick<AuditLogRow, 'object_type' | 'object_id' | 'object_label'>): {
    primary: string
    secondary: string | null
} {
    const label = row.object_label?.trim() || null
    const id = row.object_id?.trim() || null
    if (label && id && label !== id) {
        return { primary: label, secondary: id }
    }
    return { primary: label || id || '—', secondary: null }
}

export function auditLogFilename(from: string, to: string): string {
    const fmt = (d: string) => d.split('-').reverse().join('.')
    if (from && to) return `Журнал действий с ${fmt(from)} по ${fmt(to)}.xlsx`
    if (from) return `Журнал действий с ${fmt(from)}.xlsx`
    if (to) return `Журнал действий по ${fmt(to)}.xlsx`
    return 'Журнал действий администраторов.xlsx'
}

export function auditLogSheet(rows: readonly AuditLogRow[]): Sheet {
    return {
        name: 'Журнал действий',
        columnWidths: [22, 24, 28, 26, 20, 32, 28, 34, 34, 22, 36, 18],
        wrapColumns: [5, 7, 8, 10],
        rows: [
            [
                'Время (UTC+5)',
                'Время (UTC)',
                'Кто (email)',
                'Действие',
                'Тип объекта',
                'Объект',
                'Ключ / ID объекта',
                'Было',
                'Стало',
                'Результат',
                'Причина отказа',
                'IP-адрес',
            ],
            ...rows.map((row) => {
                const change = formatAuditChange(row)
                return [
                    formatAuditTimeLocal(row.created_at),
                    formatAuditTimeUtc(row.created_at),
                    row.actor_email || row.actor_id || 'Система',
                    AUDIT_ACTION_LABELS[row.action] || row.action,
                    AUDIT_OBJECT_TYPE_LABELS[row.object_type] || row.object_type,
                    row.object_label || row.object_id || '—',
                    row.object_id || '—',
                    change.before,
                    row.action === 'stop.activation' ? [change.summary, change.after].join('\n') : change.after,
                    row.result === 'success' ? 'Успешно' : 'Ошибка',
                    row.error || '—',
                    row.ip || '—',
                ]
            }),
        ],
    }
}
