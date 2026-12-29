import { NextResponse } from 'next/server'
import { requireModuleAccess } from '@/lib/module-access'
import { parseUploadedStopFile, SpreadsheetReadError } from '@/lib/assistant/spreadsheet'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Разбор загруженного пользователем файла (.xlsx, .csv, .tsv, .txt) со списком
 * остановок перед отправкой в чат ИИ-ассистента (задача 1-183).
 */
export async function POST(request: Request) {
    const access = await requireModuleAccess('stops', 'profile-or-admin')
    if (!access.allowed) return access.response

    try {
        const form = await request.formData()
        const file = form.get('file')
        if (!(file instanceof File)) {
            return NextResponse.json({ error: 'Файл не передан. Выберите файл Excel (.xlsx) или CSV.' }, { status: 400 })
        }
        const bytes = new Uint8Array(await file.arrayBuffer())
        const parsed = parseUploadedStopFile(file.name || 'list.xlsx', bytes)
        return NextResponse.json({
            filename: parsed.filename,
            sheetName: parsed.sheetName,
            totalRows: parsed.totalRows,
            truncated: parsed.truncated,
            rows: parsed.rows,
            preview: parsed.rows.slice(0, 3).map(r => r.raw),
        })
    } catch (error) {
        if (error instanceof SpreadsheetReadError) {
            return NextResponse.json({ error: error.message }, { status: 400 })
        }
        console.error('Assistant file parse failed:', error instanceof Error ? error.message : 'unknown error')
        return NextResponse.json({ error: 'Не удалось прочитать файл. Проверьте, что это неповреждённый .xlsx или .csv.' }, { status: 400 })
    }
}
