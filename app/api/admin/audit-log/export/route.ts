import { NextRequest, NextResponse } from 'next/server'
import { createXlsx } from '@/lib/exports/xlsx'
import {
    auditLogFilename,
    auditLogSheet,
    parseAuditLogFilters,
    type AuditLogRow,
} from '@/lib/audit/present'
import {
    AUDIT_SELECT_COLUMNS,
    applyAuditFilters,
    isMissingAuditTable,
    verifyAuditAdmin,
} from '@/lib/audit/query'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const BATCH_SIZE = 1000
const MAX_EXPORT_ROWS = 10_000

export async function GET(request: NextRequest) {
    let guard
    try {
        guard = await verifyAuditAdmin()
    } catch (error) {
        console.error('Admin audit log export auth failed', error)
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
        const rows: AuditLogRow[] = []

        for (let offset = 0; offset < MAX_EXPORT_ROWS; offset += BATCH_SIZE) {
            const { data, error } = await applyAuditFilters(
                adminClient
                    .from('admin_audit_log')
                    .select(AUDIT_SELECT_COLUMNS)
                    .order('created_at', { ascending: false })
                    .order('id', { ascending: false })
                    .range(offset, offset + BATCH_SIZE - 1),
                filters,
            )
            if (error) {
                if (isMissingAuditTable(error)) {
                    return NextResponse.json(
                        { error: 'Таблица журнала действий ещё не создана: примените sql/admin_audit_log.sql' },
                        { status: 503 },
                    )
                }
                throw error
            }
            const batch = (data ?? []) as AuditLogRow[]
            rows.push(...batch)
            if (batch.length < BATCH_SIZE) break
        }

        const xlsx = createXlsx([auditLogSheet(rows)])
        const filename = auditLogFilename(filters.from, filters.to)
        return new NextResponse(Buffer.from(xlsx), {
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
                'Cache-Control': 'private, no-store',
            },
        })
    } catch (error) {
        console.error('Admin audit log export failed', error)
        return NextResponse.json({ error: 'Не удалось сформировать Excel-выгрузку журнала' }, { status: 500 })
    }
}
