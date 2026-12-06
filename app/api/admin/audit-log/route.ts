import { NextRequest, NextResponse } from 'next/server'
import { parseAuditLogFilters, type AuditLogRow } from '@/lib/audit/present'
import {
    AUDIT_SELECT_COLUMNS,
    applyAuditFilters,
    isMissingAuditTable,
    verifyAuditAdmin,
} from '@/lib/audit/query'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
    let guard
    try {
        guard = await verifyAuditAdmin()
    } catch (error) {
        console.error('Admin audit log auth check failed', error)
        return NextResponse.json({ error: 'Ошибка проверки прав доступа' }, { status: 500 })
    }
    if ('denial' in guard) return guard.denial

    let filters
    try {
        filters = parseAuditLogFilters(request.nextUrl.searchParams)
    } catch (error) {
        return NextResponse.json(
            { error: error instanceof Error ? error.message : 'Некорректные параметры фильтра' },
            { status: 400 },
        )
    }

    try {
        const { adminClient } = guard
        const start = filters.page * filters.pageSize
        const end = start + filters.pageSize - 1

        const rowsQuery = applyAuditFilters(
            adminClient
                .from('admin_audit_log')
                .select(AUDIT_SELECT_COLUMNS, { count: 'exact' })
                .order('created_at', { ascending: false })
                .order('id', { ascending: false })
                .range(start, end),
            filters,
        )

        const facetsQuery = adminClient
            .from('admin_audit_log')
            .select('actor_email,object_type,object_id,object_label')
            .order('created_at', { ascending: false })
            .limit(1000)

        const [rowsResult, facetsResult] = await Promise.all([rowsQuery, facetsQuery])
        if (rowsResult.error) {
            if (isMissingAuditTable(rowsResult.error)) {
                return NextResponse.json(
                    { error: 'Таблица журнала действий ещё не создана: примените sql/admin_audit_log.sql' },
                    { status: 503 },
                )
            }
            throw rowsResult.error
        }

        const actorsSet = new Set<string>()
        const settingMap = new Map<string, string>()
        for (const item of facetsResult.data ?? []) {
            if (item.actor_email) actorsSet.add(item.actor_email)
            if (item.object_type === 'setting' && item.object_id && !settingMap.has(item.object_id)) {
                settingMap.set(item.object_id, item.object_label || item.object_id)
            }
        }

        return NextResponse.json({
            rows: (rowsResult.data ?? []) as AuditLogRow[],
            total: rowsResult.count ?? 0,
            page: filters.page,
            pageSize: filters.pageSize,
            actors: [...actorsSet].sort((a, b) => a.localeCompare(b, 'ru')),
            settingObjects: [...settingMap.entries()]
                .map(([id, label]) => ({ id, label }))
                .sort((a, b) => a.label.localeCompare(b.label, 'ru')),
        })
    } catch (error) {
        console.error('Admin audit log read failed', error)
        return NextResponse.json({ error: 'Не удалось загрузить журнал действий' }, { status: 500 })
    }
}
