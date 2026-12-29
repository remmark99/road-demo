import { unzipSync, strFromU8 } from 'fflate'

/**
 * Чтение списков остановок из загруженных файлов (.xlsx, .csv, .tsv, .txt)
 * и из вставленного текстом сообщения (в т.ч. с разорванными переносами строк).
 *
 * Для .xlsx используется уже установленный fflate + прямой разбор OOXML XML —
 * без тяжёлых внешних зависимостей. Неподдерживаемые форматы (.xls, .pdf,
 * запароленный Excel, битый архив) возвращают понятную причину на русском.
 */

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024
export const MAX_RECONCILE_ROWS = 1000

export class SpreadsheetReadError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'SpreadsheetReadError'
    }
}

export interface StopListRow {
    /** Исходный номер строки (из файла/списка или порядковый 1..N). */
    rowNumber: number
    /** Сырой текст строки для отображения в итоговой таблице. */
    raw: string
    /** Извлечённое название остановки (если колонки разделены). */
    name?: string
    /** Извлечённый адрес/привязка (если колонки разделены). */
    address?: string
    /** Извлечённый номер/код остановки или ID (если есть отдельная колонка). */
    code?: string
}

export interface ParsedSpreadsheet {
    filename: string
    sheetName: string | null
    rows: StopListRow[]
    totalRows: number
    truncated: boolean
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46] // %PDF

function hasMagic(bytes: Uint8Array, magic: number[]): boolean {
    if (bytes.length < magic.length) return false
    for (let i = 0; i < magic.length; i++) if (bytes[i] !== magic[i]) return false
    return true
}

function decodeXmlEntities(text: string): string {
    return text.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (_, entity: string) => {
        if (entity === 'amp') return '&'
        if (entity === 'lt') return '<'
        if (entity === 'gt') return '>'
        if (entity === 'quot') return '"'
        if (entity === 'apos') return "'"
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = Number.parseInt(entity.slice(2), 16)
            return Number.isFinite(code) ? String.fromCodePoint(code) : ''
        }
        if (entity.startsWith('#')) {
            const code = Number.parseInt(entity.slice(1), 10)
            return Number.isFinite(code) ? String.fromCodePoint(code) : ''
        }
        return ''
    })
}

function cellColIndex(ref: string): number {
    const match = /^([A-Z]+)/i.exec(ref)
    if (!match) return -1
    let col = 0
    for (const ch of match[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64)
    return col - 1
}

function parseSharedStrings(xml: string): string[] {
    const strings: string[] = []
    const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g
    let m: RegExpExecArray | null
    while ((m = siRe.exec(xml)) !== null) {
        const inner = m[1]
        const parts: string[] = []
        const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
        let tm: RegExpExecArray | null
        while ((tm = tRe.exec(inner)) !== null) parts.push(decodeXmlEntities(tm[1]))
        strings.push(parts.join(''))
    }
    return strings
}

function parseSheetXml(xml: string, sharedStrings: string[]): string[][] {
    const rows: string[][] = []
    const rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g
    let rm: RegExpExecArray | null
    while ((rm = rowRe.exec(xml)) !== null) {
        const cells: string[] = []
        let nextCol = 0
        const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
        let cm: RegExpExecArray | null
        while ((cm = cellRe.exec(rm[1])) !== null) {
            const attrs = cm[1] ?? ''
            const body = cm[2] ?? ''
            const refMatch = /\br="([^"]+)"/.exec(attrs)
            const typeMatch = /\bt="([^"]+)"/.exec(attrs)
            const col = refMatch ? cellColIndex(refMatch[1]) : nextCol
            const idx = col >= 0 ? col : nextCol
            nextCol = idx + 1
            const type = typeMatch?.[1] ?? ''
            let value = ''
            if (type === 's') {
                const vm = /<v>([\s\S]*?)<\/v>/.exec(body)
                const si = vm ? Number.parseInt(vm[1].trim(), 10) : -1
                value = si >= 0 && si < sharedStrings.length ? sharedStrings[si] : ''
            } else if (type === 'inlineStr') {
                const parts: string[] = []
                const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
                let tm: RegExpExecArray | null
                while ((tm = tRe.exec(body)) !== null) parts.push(decodeXmlEntities(tm[1]))
                value = parts.join('')
            } else if (type === 'str' || type === 'b' || type === 'e' || type === '') {
                const vm = /<v>([\s\S]*?)<\/v>/.exec(body)
                value = vm ? decodeXmlEntities(vm[1]) : ''
            }
            cells[idx] = value.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim()
        }
        // Заполняем пропуски пустыми строками
        for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = ''
        if (cells.some(c => c.length > 0)) rows.push(cells)
    }
    return rows
}

function readZipEntry(files: Record<string, Uint8Array>, target: string): string | null {
    const norm = target.replace(/^\/+/, '')
    if (files[norm]) return strFromU8(files[norm])
    const lower = norm.toLowerCase()
    for (const key of Object.keys(files)) {
        if (key.toLowerCase() === lower) return strFromU8(files[key])
    }
    return null
}

function extractXlsxSheets(bytes: Uint8Array): { name: string; grid: string[][] }[] {
    let files: Record<string, Uint8Array>
    try {
        files = unzipSync(bytes)
    } catch {
        throw new SpreadsheetReadError('Не удалось открыть файл .xlsx: архив повреждён или это не настоящий файл Excel (.xlsx).')
    }
    const keys = Object.keys(files).map(k => k.toLowerCase())
    if (keys.some(k => k.includes('encryptedpackage') || k.includes('encryptioninfo'))) {
        throw new SpreadsheetReadError('Файл Excel защищён паролем. Снимите защиту паролем и загрузите файл снова.')
    }
    const sharedXml = readZipEntry(files, 'xl/sharedStrings.xml')
    const sharedStrings = sharedXml ? parseSharedStrings(sharedXml) : []

    const workbookXml = readZipEntry(files, 'xl/workbook.xml')
    const relsXml = readZipEntry(files, 'xl/_rels/workbook.xml.rels')
    const sheets: { name: string; target: string }[] = []

    if (workbookXml && relsXml) {
        const relMap = new Map<string, string>()
        const relRe = /<Relationship\b[^>]*>/g
        let rm: RegExpExecArray | null
        while ((rm = relRe.exec(relsXml)) !== null) {
            const id = /\bId="([^"]+)"/.exec(rm[0])?.[1]
            const target = /\bTarget="([^"]+)"/.exec(rm[0])?.[1]
            if (id && target) {
                const clean = target.startsWith('/') ? target.slice(1) : target.startsWith('xl/') ? target : `xl/${target.replace(/^\.\//, '')}`
                relMap.set(id, clean)
            }
        }
        const sheetRe = /<sheet\b[^>]*>/g
        let sm: RegExpExecArray | null
        while ((sm = sheetRe.exec(workbookXml)) !== null) {
            const name = decodeXmlEntities(/\bname="([^"]+)"/.exec(sm[0])?.[1] ?? 'Лист')
            const rid = /\br:id="([^"]+)"/.exec(sm[0])?.[1]
            const target = rid ? relMap.get(rid) : undefined
            if (target) sheets.push({ name, target })
        }
    }

    // Фоллбек, если нестандартный workbook.xml
    if (!sheets.length) {
        const sheetKeys = Object.keys(files)
            .filter(k => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
            .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        sheetKeys.forEach((target, i) => sheets.push({ name: `Лист ${i + 1}`, target }))
    }

    if (!sheets.length) {
        throw new SpreadsheetReadError('В файле .xlsx не найдено ни одного листа с данными.')
    }

    return sheets.map(s => {
        const xml = readZipEntry(files, s.target)
        return { name: s.name, grid: xml ? parseSheetXml(xml, sharedStrings) : [] }
    })
}

function decodeTextBuffer(bytes: Uint8Array): string {
    // Сначала пробуем строгий UTF-8, при ошибке — Windows-1251 (частый экспорт CSV из русского Excel)
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        return text.replace(/^\uFEFF/, '')
    } catch {
        try {
            return new TextDecoder('windows-1251').decode(bytes)
        } catch {
            return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '')
        }
    }
}

function parseDelimited(text: string, forcedSep?: string): string[][] {
    const sample = text.split(/\r?\n/).filter(l => l.trim()).slice(0, 10)
    const sep = forcedSep ?? (() => {
        const counts = { '\t': 0, ';': 0, ',': 0 }
        for (const line of sample) {
            counts['\t'] += (line.match(/\t/g) ?? []).length
            counts[';'] += (line.match(/;/g) ?? []).length
            counts[','] += (line.match(/,/g) ?? []).length
        }
        if (counts['\t'] > 0 && counts['\t'] >= counts[';'] && counts['\t'] >= counts[',']) return '\t'
        if (counts[';'] > 0 && counts[';'] >= counts[',']) return ';'
        if (counts[','] > 0) return ','
        return null
    })()

    if (!sep) {
        return text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => [l])
    }

    const rows: string[][] = []
    let row: string[] = []
    let cell = ''
    let inQuotes = false
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        if (inQuotes) {
            if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ }
            else if (ch === '"') inQuotes = false
            else cell += ch
            continue
        }
        if (ch === '"' && cell.length === 0) { inQuotes = true; continue }
        if (ch === sep) { row.push(cell.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim()); cell = ''; continue }
        if (ch === '\r') continue
        if (ch === '\n') {
            row.push(cell.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim())
            if (row.some(c => c.length > 0)) rows.push(row)
            row = []
            cell = ''
            continue
        }
        cell += ch
    }
    if (cell.length > 0 || row.length > 0) {
        row.push(cell.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim())
        if (row.some(c => c.length > 0)) rows.push(row)
    }
    return rows
}

const HEADER_NUMBER = /^(№|n|no|п\/п|№\s*п\/п|номер\s*п\/п|#)$/i
const HEADER_NAME = /(наименован|назван|остановк|павильон|объект|stop|name)/i
const HEADER_ADDRESS = /(адрес|привязк|расположен|улиц|местополож|address|location)/i
const HEADER_DIRECTION = /(направлен|сторон|ориентир|direction)/i
const HEADER_CODE = /^(id|код|шифр|инв|номер\s*останов|№\s*останов|код\s*павильон|short_name)$/i
const SUMMARY_ROW = /^(итого|всего|total|примечан|подпись|утвержд)/i

interface ColumnMapping {
    headerRowIndex: number
    numCol: number
    nameCol: number
    addrCol: number
    dirCol: number
    codeCol: number
}

function detectColumns(grid: string[][]): ColumnMapping {
    const scanLimit = Math.min(grid.length, 10)
    for (let r = 0; r < scanLimit; r++) {
        const row = grid[r]
        let numCol = -1, nameCol = -1, addrCol = -1, dirCol = -1, codeCol = -1
        let headerHits = 0
        row.forEach((raw, c) => {
            const cell = raw.trim()
            if (!cell) return
            if (HEADER_NUMBER.test(cell)) { if (numCol < 0) numCol = c; headerHits++; return }
            if (HEADER_CODE.test(cell)) { if (codeCol < 0) codeCol = c; headerHits++; return }
            if (HEADER_ADDRESS.test(cell)) { if (addrCol < 0) addrCol = c; headerHits++; return }
            if (HEADER_DIRECTION.test(cell)) { if (dirCol < 0) dirCol = c; headerHits++; return }
            if (HEADER_NAME.test(cell)) { if (nameCol < 0) nameCol = c; headerHits++; return }
        })
        if (headerHits >= 2 || (headerHits >= 1 && (nameCol >= 0 || addrCol >= 0))) {
            return { headerRowIndex: r, numCol, nameCol, addrCol, dirCol, codeCol }
        }
    }
    return { headerRowIndex: -1, numCol: -1, nameCol: -1, addrCol: -1, dirCol: -1, codeCol: -1 }
}

function gridToStopRows(grid: string[][]): StopListRow[] {
    if (!grid.length) return []
    const map = detectColumns(grid)
    const startRow = map.headerRowIndex >= 0 ? map.headerRowIndex + 1 : 0
    const result: StopListRow[] = []

    for (let r = startRow; r < grid.length; r++) {
        const row = grid[r].map(c => c.trim())
        const nonEmpty = row.filter(Boolean)
        if (!nonEmpty.length) continue
        if (nonEmpty.length === 1 && /^\d+[.)]?$/.test(nonEmpty[0])) continue
        if (SUMMARY_ROW.test(nonEmpty[0])) continue

        let rowNumber = result.length + 1
        if (map.numCol >= 0 && /^\d{1,5}[.)]?$/.test(row[map.numCol] ?? '')) {
            rowNumber = Number.parseInt(row[map.numCol], 10)
        } else if (map.headerRowIndex < 0 && row.length >= 2 && /^\d{1,5}[.)]?$/.test(row[0])) {
            rowNumber = Number.parseInt(row[0], 10)
        }

        if (map.nameCol >= 0 || map.addrCol >= 0 || map.codeCol >= 0) {
            const nameParts = [
                map.nameCol >= 0 ? row[map.nameCol] : '',
                map.dirCol >= 0 ? row[map.dirCol] : '',
            ].filter(Boolean)
            const name = nameParts.join(' ').trim() || undefined
            const address = map.addrCol >= 0 && row[map.addrCol] ? row[map.addrCol] : undefined
            const code = map.codeCol >= 0 && row[map.codeCol] ? row[map.codeCol] : undefined
            const combined = [code, name, address].filter(Boolean).join(' — ')
            if (!combined) continue
            result.push({ rowNumber, raw: combined, name, address, code })
            continue
        }

        // Без явных заголовков: если первая колонка — порядковый номер, отбрасываем её из текста
        const contentCells = row.length >= 2 && /^\d{1,5}[.)]?$/.test(row[0]) ? row.slice(1).filter(Boolean) : nonEmpty
        if (!contentCells.length) continue
        if (contentCells.length === 1) {
            const parsed = splitRawEntry(contentCells[0], rowNumber)
            if (parsed) result.push(parsed)
        } else {
            const name = contentCells[0]
            const address = contentCells.slice(1).join(', ')
            result.push({ rowNumber, raw: contentCells.join(' — '), name, address })
        }
    }
    return result
}

const LEADING_NUM = /^\s*(\d{1,4})\s*[.)]\s+(.+)$/

function splitRawEntry(line: string, fallbackNum: number): StopListRow | null {
    const trimmed = line.replace(/\s+/g, ' ').trim()
    if (!trimmed) return null
    if (/^(?:№\s*)?(?:наименование|название)\b/i.test(trimmed)) return null
    if (SUMMARY_ROW.test(trimmed)) return null
    const m = LEADING_NUM.exec(trimmed)
    const rowNumber = m ? Number.parseInt(m[1], 10) : fallbackNum
    const raw = (m ? m[2] : trimmed).trim()
    if (!raw || raw.length < 2) return null
    return { rowNumber, raw }
}

/**
 * Разбор списка остановок из обычного текста (вставка в чат, копипаста из PDF/Excel/Word).
 * Склеивает разорванные переносы внутри нумерованных строк («6. Остановка ул. Энгельса (не\nчетная) ул. Энгельса, д.29»).
 */
export function parseTextStopList(text: string): StopListRow[] {
    const rawLines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    if (!rawLines.length) return []

    // Убираем возможный вводный вопрос до начала списка («Проверь список остановок:») и заголовок таблицы
    const numberedIndices: number[] = []
    rawLines.forEach((line, idx) => {
        if (/^\d{1,4}\s*[.)]\s+\S/.test(line)) numberedIndices.push(idx)
    })

    // Вариант 1: нумерованный список (как у заказчика — 1..194 с переносами внутри пунктов)
    if (numberedIndices.length >= 2) {
        const joined: { num: number; text: string }[] = []
        for (let i = numberedIndices[0]; i < rawLines.length; i++) {
            const line = rawLines[i]
            if (/^№\s*наименован/i.test(line)) continue
            const m = /^\s*(\d{1,4})\s*[.)]\s+(.+)$/.exec(line)
            if (m) {
                const num = Number.parseInt(m[1], 10)
                const prevNum = joined.at(-1)?.num ?? 0
                // Защита от ложного совпадения адреса «25.05» или одиночной цифры в продолжении строки:
                // номер следующего пункта должен идти после предыдущего (допускаем пропуски до 20)
                if (!joined.length || (num > prevNum && num <= prevNum + 20)) {
                    joined.push({ num, text: m[2].trim() })
                    continue
                }
            }
            if (joined.length) {
                // Отсекаем хвостовой вопрос после списка (если строка длинная и с вопросительным знаком без цифр/адреса)
                if (i === rawLines.length - 1 && /\?\s*$/.test(line) && /(в сети|работают|проверь|сверь|подскаж)/i.test(line)) {
                    continue
                }
                joined[joined.length - 1].text += ` ${line}`
            }
        }
        return joined.map(item => ({ rowNumber: item.num, raw: item.text.replace(/\s+/g, ' ').trim() }))
    }

    // Вариант 2: табличные строки с табами или точкой с запятой (копипаста из Excel)
    const tabLines = rawLines.filter(l => l.includes('\t') || l.includes(';'))
    if (tabLines.length >= 2) {
        return gridToStopRows(parseDelimited(rawLines.join('\n')))
    }

    // Вариант 3: маркированный или построчный список
    const rows: StopListRow[] = []
    for (const line of rawLines) {
        const clean = line.replace(/^[-•*–—]\s+/, '').trim()
        // Пропускаем вводную строку-просьбу перед списком
        if (!rows.length && /^(проверь|сверь|сопоставь|посмотри|вот список|список остановок|в сети ли)/i.test(clean) && clean.endsWith(':')) {
            continue
        }
        const entry = splitRawEntry(clean, rows.length + 1)
        if (entry) rows.push(entry)
    }
    return rows
}

/**
 * Определяет, вставил ли пользователь в чат большой список остановок текстом
 * (чтобы сверить его детерминированно на сервере без потери строк моделью).
 */
export function detectInlineStopList(text: string): StopListRow[] | null {
    const trimmed = text.trim()
    if (trimmed.length < 40) return null
    const lines = trimmed.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    if (lines.length < 4) return null

    const parsed = parseTextStopList(trimmed)
    if (parsed.length < 4) return null

    // Убеждаемся, что это действительно перечень остановок/адресов, а не произвольный длинный текст
    const stopLike = parsed.filter(r => /(останов|ул\.|улица|пр\.|пр-т|проспект|мкр|микрорайон|шоссе|переулок|школа|рынок|колледж|д\.\s*\d|\(\d{1,3}-\d{2}\)|четн)/i.test(r.raw)).length
    const hasNumberedList = lines.filter(l => /^\d{1,4}\s*[.)]\s+/.test(l)).length >= 4
    const hasTabTable = lines.filter(l => l.includes('\t')).length >= 4

    if (hasNumberedList && (stopLike >= 2 || parsed.length >= 6)) return parsed
    if (hasTabTable && stopLike >= 2) return parsed
    if (stopLike >= Math.max(4, Math.ceil(parsed.length * 0.6))) return parsed
    return null
}

/** Разбор загруженного файла (.xlsx, .csv, .tsv, .txt) в список строк для сверки. */
export function parseUploadedStopFile(filename: string, bytes: Uint8Array): ParsedSpreadsheet {
    if (!bytes.byteLength) {
        throw new SpreadsheetReadError('Загруженный файл пустой. Проверьте файл и попробуйте снова.')
    }
    if (bytes.byteLength > MAX_UPLOAD_BYTES) {
        throw new SpreadsheetReadError(`Файл слишком большой (лимит ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} МБ). Оставьте в файле только таблицу со списком остановок.`)
    }

    const lower = filename.toLowerCase()
    if (lower.endsWith('.pdf') || hasMagic(bytes, PDF_MAGIC)) {
        throw new SpreadsheetReadError('PDF-файлы не поддерживаются напрямую. Загрузите Excel (.xlsx), CSV или вставьте список остановок текстом в чат.')
    }
    if (hasMagic(bytes, OLE2_MAGIC)) {
        if (lower.endsWith('.xlsx')) {
            throw new SpreadsheetReadError('Файл Excel защищён паролем или сохранён в старом бинарном формате. Снимите пароль и пересохраните как .xlsx.')
        }
        throw new SpreadsheetReadError('Старый бинарный формат Excel (.xls) не поддерживается. Откройте файл в Excel / LibreOffice, сохраните как «Книга Excel (.xlsx)» или CSV и загрузите снова.')
    }

    let sheetName: string | null = null
    let allRows: StopListRow[] = []

    if (lower.endsWith('.xlsx') || hasMagic(bytes, ZIP_MAGIC)) {
        const sheets = extractXlsxSheets(bytes)
        // Берём первый лист, из которого извлеклись строки остановок (или самый большой непустой)
        let best: { name: string; rows: StopListRow[] } | null = null
        for (const sheet of sheets) {
            const rows = gridToStopRows(sheet.grid)
            if (rows.length > (best?.rows.length ?? 0)) best = { name: sheet.name, rows }
        }
        if (!best || !best.rows.length) {
            throw new SpreadsheetReadError('В файле Excel не найдено строк со списком остановок (листы пустые или содержат только заголовки).')
        }
        sheetName = best.name
        allRows = best.rows
    } else if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
        const text = decodeTextBuffer(bytes)
        if (!text.trim()) {
            throw new SpreadsheetReadError('Текстовый файл пустой.')
        }
        allRows = lower.endsWith('.txt') ? parseTextStopList(text) : gridToStopRows(parseDelimited(text, lower.endsWith('.tsv') ? '\t' : undefined))
        if (!allRows.length) {
            throw new SpreadsheetReadError('В файле не удалось выделить строки со списком остановок.')
        }
    } else {
        throw new SpreadsheetReadError(`Формат файла «${filename}» не поддерживается. Поддерживаются Excel (.xlsx), CSV (.csv), TSV (.tsv) и текст (.txt).`)
    }

    const truncated = allRows.length > MAX_RECONCILE_ROWS
    return {
        filename,
        sheetName,
        rows: truncated ? allRows.slice(0, MAX_RECONCILE_ROWS) : allRows,
        totalRows: allRows.length,
        truncated,
    }
}
