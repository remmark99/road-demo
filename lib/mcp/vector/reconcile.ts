import type { ChatTable } from '@/lib/assistant/table'
import type { StopListRow } from '@/lib/assistant/spreadsheet'
import { durationText, localTime, minutesBetween } from './args'
import { stopLabel, type Directory, type DirectoryStop, type EquipmentStateRow } from './directory'

/**
 * Построчная сверка списка остановок (из Excel, CSV или текста) с реестром
 * «Вектора города»: для каждой входной строки определяет совпадение
 * (Найдена / Неоднозначна / Не найдена) и фактический статус оборудования.
 * Ни одна строка не теряется: total === found + ambiguous + not_found.
 */

export type MatchStatus = 'found' | 'ambiguous' | 'not_found'
export type ConnectivityLabel = 'В сети' | 'Частично' | 'Не в сети' | 'Нет оборудования' | 'Нет данных'

export interface CandidateMatch {
    stop_id: number
    stop: string
    address: string | null
    connectivity: ConnectivityLabel
    cameras_online: number
    cameras_total: number
    controller_status: string | null
    offline_for: string | null
}

export interface ReconcileRowResult {
    row_number: number
    input: string
    match_status: MatchStatus
    match_label: 'Найдена' | 'Неоднозначна' | 'Не найдена'
    stop_id: number | null
    stop: string | null
    address: string | null
    connectivity: ConnectivityLabel | null
    cameras: string | null
    controller: string | null
    offline_since: string | null
    offline_for: string | null
    note: string
    candidates?: CandidateMatch[]
}

export interface ReconcileResult {
    as_of: string
    source: string
    total: number
    summary: {
        found: number
        ambiguous: number
        not_found: number
        online: number
        partial: number
        offline: number
        no_equipment: number
    }
    items: ReconcileRowResult[]
    table: ChatTable
}

const STOP_WORDS = new Set([
    'остановка', 'ост', 'павильон', 'г', 'город', 'сургут', 'ул', 'улица', 'пр', 'прт', 'проспект',
    'пер', 'переулок', 'ш', 'шоссе', 'б', 'бульвар', 'пл', 'площадь', 'пос', 'поселок', 'п',
    'д', 'дом', 'стр', 'строение', 'корп', 'к', 'в', 'на', 'по', 'со', 'стороны', 'стороне',
    'районе', 'район', 'дома', 'стор', 'сторону', 'к', 'от', 'до', 'у', 'и', 'им', 'имени',
    'четная', 'нечетная', 'сторона', 'не',
])

const STREET_MARKER_RE = /(?:^|[\s,(])(?:ул\.?|улица|пр-?т\.?|пр\.|проспект|пер\.?|переулок|шоссе|ш\.|бульвар|б-р)\s*([а-яё0-9.\-\s]{2,40}?)(?=\s*(?:,|д\.?\s*\d|\(|\d+\s*(?:[а-яё/]|$)|$))/gi
const STREET_SUFFIX_RE = /([а-яё][а-яё\-]{2,24})\s+(?:ул\.?|улица|пр-?т\.?|проспект|шоссе|переулок)(?=\s*(?:,|д\.?\s*\d|\d|$))/gi
const HOUSE_RE = /(?:д\.?\s*|дом\s+|,\s*)(\d{1,3}(?:[/-]\d{1,2})?[а-яё]?)(?=$|[\s,.)])/gi
const LOCATION_CODE_RE = /\b(\d{1,3}-\d{2})\b/g

function normalizeText(text: string): string {
    return text
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[«»"'„“]/g, ' ')
        .replace(/№\s*(\d+)/g, '№$1')
        .replace(/(\d+)\s*-?\s*(?:й|я|ый|ая)?\s*(?:мкрн?\.?|микрорайон[а-я]*)\b/g, '$1 мкр')
        .replace(/\bмед\.?\s*училищ[а-я]*/g, 'медучилище')
        .replace(/\bмедицинск[а-я]*\s+(?:колледж|училищ)[а-я]*/g, 'медучилище')
        .replace(/\bне\s*четн[а-я]*/g, 'нечетная')
        .replace(/\b(?<!не)четн[а-я]*/g, 'четная')
        .replace(/\bпр-?т\.?/g, 'проспект')
        .replace(/\bпр\./g, 'проспект ')
        .replace(/\bул\./g, 'улица ')
        .replace(/\bпос\./g, 'поселок ')
        .replace(/\bд\./g, 'д. ')
        .replace(/\s+/g, ' ')
        .trim()
}

function significantTokens(text: string): string[] {
    const norm = normalizeText(text)
    const raw = norm.replace(/[.,;:!?()]/g, ' ').split(/\s+/).filter(Boolean)
    const out: string[] = []
    for (const tok of raw) {
        if (STOP_WORDS.has(tok)) continue
        if (tok.length === 1 && !/\d/.test(tok)) continue
        if (/^\d{1,3}-\d{2}$/.test(tok)) continue
        if (/^№\d+$/.test(tok)) { out.push(tok); out.push(tok.slice(1)); continue }
        out.push(tok)
    }
    return [...new Set(out)]
}

function extractHouses(text: string): string[] {
    const norm = text.toLowerCase().replace(/ё/g, 'е')
    const found = new Set<string>()
    // Убираем коды павильонов (98-25) и «50 лет ВЛКСМ» / «30 лет Победы» / «42 мкр» / «Школа №4»
    const cleaned = norm
        .replace(/\(\s*\d{1,3}-\d{2}\s*\)/g, ' ')
        .replace(/\b\d+\s*-?\s*(?:й|я)?\s*(?:мкрн?\.?|микрорайон\w*)/g, ' ')
        .replace(/\b(?:30|50)\s+лет\b/g, ' лет')
        .replace(/№\s*\d+/g, ' ')
        .replace(/\bмк-\d+/g, ' ')
    let m: RegExpExecArray | null
    HOUSE_RE.lastIndex = 0
    while ((m = HOUSE_RE.exec(cleaned)) !== null) {
        const h = m[1].replace(/\s+/g, '')
        // Исключаем номера с дефисом похожие на коды павильонов (типа 98-25)
        if (/^\d{1,3}-\d{2}$/.test(h)) continue
        found.add(h)
    }
    // Фоллбек: «в районе дома 32»
    const domRe = /дома?\s+(\d{1,3}(?:[/-]\d{1,2})?[а-яё]?)\b/g
    while ((m = domRe.exec(cleaned)) !== null) found.add(m[1])
    return [...found]
}

function extractStreetTokens(text: string): string[] {
    const norm = normalizeText(text)
    const tokens = new Set<string>()
    for (const re of [STREET_MARKER_RE, STREET_SUFFIX_RE]) {
        re.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = re.exec(norm)) !== null) {
            for (const tok of significantTokens(m[1])) {
                if (tok.length >= 3 && !/^\d+[а-я]?$/.test(tok)) tokens.add(tok)
            }
        }
    }
    // Также учитываем известные ключевые улицы без префикса («комсомольский проспект», «нефтеюганское шоссе», «югорский тракт»)
    const special = /\b(комсомольск[а-я]*|нефтеюганск[а-я]*|югорск[а-я]*|набережн[а-я]*|университетск[а-я]*|индустриальн[а-я]*|геологическ[а-я]*|ленин[а-я]*|мир[а-я]*|энергетик[а-я]*|островск[а-я]*|маяковск[а-я]*|крылов[а-я]*|энгельс[а-я]*|щепеткин[а-я]*|мелик-карамов[а-я]*|показаньев[а-я]*|захаров[а-я]*|быстринск[а-я]*|толст[а-я]*|республик[а-я]*|билецк[а-я]*|бахилов[а-я]*|энтузиаст[а-я]*|грибоедов[а-я]*|майск[а-я]*|киртб[а-я]*|рыбников[а-я]*|каролинск[а-я]*|петровск[а-я]*|инженерн[а-я]*|тюменск[а-я]*|пушкин[а-я]*|гагарин[а-я]*|бажов[а-я]*|губкин[а-я]*|сибирск[а-я]*|рабоч[а-я]*|школьн[а-я]*|декабрист[а-я]*|кукуевицк[а-я]*|профсоюз[а-я]*|привокзальн[а-я]*|аэрофлотск[а-я]*|московск[а-я]*|советск[а-я]*|федоров[а-я]*|есенин[а-я]*|чехов[а-я]*)\b/g
    let sm: RegExpExecArray | null
    while ((sm = special.exec(norm)) !== null) tokens.add(sm[1])
    return [...tokens]
}

function extractLocationCodes(text: string): string[] {
    const out: string[] = []
    LOCATION_CODE_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = LOCATION_CODE_RE.exec(text)) !== null) {
        // Не путаем с «МК-114» и т.п. — формат именно NN-NN (2 цифры после дефиса)
        out.push(m[1])
    }
    return [...new Set(out)]
}

function editDistanceAtMost1(a: string, b: string): boolean {
    if (Math.abs(a.length - b.length) > 1) return false
    let i = 0, j = 0, diffs = 0
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { i++; j++; continue }
        diffs++
        if (diffs > 1) return false
        if (a.length > b.length) i++
        else if (b.length > a.length) j++
        else { i++; j++ }
    }
    return diffs + (a.length - i) + (b.length - j) <= 1
}

function tokenMatches(a: string, b: string): boolean {
    if (a === b) return true
    if (/\d/.test(a) || /\d/.test(b)) return a === b
    if (a.length >= 5 && b.length >= 5) {
        const minLen = Math.min(a.length, b.length)
        const prefix = Math.min(minLen, Math.max(5, minLen - 2))
        if (a.slice(0, prefix) === b.slice(0, prefix)) return true
        if (a.length >= 6 && b.length >= 6 && editDistanceAtMost1(a, b)) return true
    }
    return false
}

function tokenOverlap(queryTokens: string[], targetTokens: string[]): number {
    if (!queryTokens.length || !targetTokens.length) return 0
    let hits = 0
    for (const qt of queryTokens) {
        if (targetTokens.some(tt => tokenMatches(qt, tt))) hits++
    }
    return hits
}

const GENERIC_PREFIXES = new Set([
    'магазин', 'маг', 'кинотеатр', 'трц', 'тц', 'тк', 'жк', 'мкр', 'микрорайон',
])

function coreTokens(tokens: string[]): string[] {
    const core = tokens.filter(t => !GENERIC_PREFIXES.has(t))
    return core.length ? core : tokens
}

interface IndexedStop {
    stop: DirectoryStop
    normName: string
    normAddr: string
    nameTokens: string[]
    coreNameTokens: string[]
    addrTokens: string[]
    allTokens: string[]
    streetTokens: string[]
    houses: string[]
    parity: 'even' | 'odd' | null
    locationIds: string[]
}

function detectParity(text: string): 'even' | 'odd' | null {
    const norm = normalizeText(text)
    if (/\bнечетная\b/.test(norm)) return 'odd'
    if (/\bчетная\b/.test(norm)) return 'even'
    return null
}

function houseNumberParity(houses: string[]): 'even' | 'odd' | null {
    for (const h of houses) {
        const m = /^(\d+)/.exec(h)
        if (!m) continue
        return Number.parseInt(m[1], 10) % 2 === 0 ? 'even' : 'odd'
    }
    return null
}

function buildIndex(directory: Directory): IndexedStop[] {
    const locByStop = new Map<number, string[]>()
    for (const [loc, stopId] of directory.stopByLocation.entries()) {
        const list = locByStop.get(stopId) ?? []
        list.push(loc)
        locByStop.set(stopId, list)
    }
    return directory.stops.map(stop => {
        const nameText = [stop.name, stop.short_name].filter(Boolean).join(' ')
        const addrText = [stop.address, stop.description].filter(Boolean).join(' ')
        const houses = extractHouses(stop.address ?? '')
        const nameTokens = significantTokens(nameText)
        return {
            stop,
            normName: normalizeText(stop.name ?? stop.short_name ?? ''),
            normAddr: normalizeText(stop.address ?? ''),
            nameTokens,
            coreNameTokens: coreTokens(nameTokens),
            addrTokens: significantTokens(addrText),
            allTokens: significantTokens([nameText, addrText].join(' ')),
            streetTokens: extractStreetTokens([stop.address, stop.name, stop.description].filter(Boolean).join(' ')),
            houses,
            parity: detectParity([stop.description, stop.address].filter(Boolean).join(' ')) ?? houseNumberParity(houses),
            locationIds: locByStop.get(stop.id) ?? [],
        }
    })
}

function stopEquipmentInfo(directory: Directory, stop: DirectoryStop, now: number) {
    const cameras = directory.camerasByStop.get(stop.id) ?? []
    const states = directory.statesByStop.get(stop.id) ?? []
    const camStates = states.filter((s): s is EquipmentStateRow => s.equipment_type === 'camera')
    const ctrlState = states.find(s => s.equipment_type === 'controller') ?? null
    const hasController = Boolean(stop.has_controller || stop.ip_address || ctrlState)
    const camTotal = Math.max(cameras.length, camStates.length)
    const camOnline = camStates.filter(s => s.status === 'online').length
    const camOffline = camStates.filter(s => s.status === 'offline').length
    const ctrlOnline = ctrlState?.status === 'online'
    const ctrlOffline = ctrlState?.status === 'offline'

    let connectivity: ConnectivityLabel
    if (camTotal === 0 && !hasController) {
        connectivity = 'Нет оборудования'
    } else if (camStates.length === 0 && !ctrlState) {
        connectivity = 'Нет данных'
    } else {
        const totalTracked = camStates.length + (ctrlState ? 1 : 0)
        const onlineTracked = camOnline + (ctrlOnline ? 1 : 0)
        const offlineTracked = camOffline + (ctrlOffline ? 1 : 0)
        if (onlineTracked === totalTracked && totalTracked > 0) connectivity = 'В сети'
        else if (offlineTracked === totalTracked && totalTracked > 0) connectivity = 'Не в сети'
        else if (onlineTracked > 0) connectivity = 'Частично'
        else connectivity = 'Нет данных'
    }

    // Самый давний текущий офлайн на этой остановке (без обрезки по суткам!)
    const offlineSinceMs = states
        .filter(s => s.status === 'offline' && s.status_since)
        .map(s => Date.parse(s.status_since!))
        .filter(Number.isFinite)
        .sort((a, b) => a - b)[0] ?? null

    const camerasText = camTotal > 0 ? `${camOnline}/${camTotal}` : 'нет'
    const controllerText = !hasController ? 'нет' : ctrlState ? (ctrlState.status === 'online' ? 'в сети' : ctrlState.status === 'offline' ? 'не в сети' : 'нет данных') : 'нет данных'

    return {
        connectivity,
        camerasOnline: camOnline,
        camerasTotal: camTotal,
        camerasText,
        controllerText,
        offlineSince: offlineSinceMs !== null ? localTime(offlineSinceMs) : null,
        offlineFor: offlineSinceMs !== null ? durationText(minutesBetween(offlineSinceMs, now)) : null,
    }
}

function scoreEntry(row: StopListRow, index: IndexedStop[], directory: Directory): { status: MatchStatus; matches: IndexedStop[]; reason: string } {
    const fullText = [row.code, row.name, row.address].filter(Boolean).join(' ') || row.raw
    const trimmed = fullText.trim()

    // 0a. Прямой числовой ID остановки
    if (/^\d{1,6}$/.test(trimmed)) {
        const byId = index.find(item => item.stop.id === Number(trimmed))
        if (byId) return { status: 'found', matches: [byId], reason: 'Совпадение по ID' }
    }

    // 0b. Прямой код павильона (location_id, например «98-25», «132-25»)
    const codes = extractLocationCodes(fullText)
    for (const code of codes) {
        const stopId = directory.stopByLocation.get(code)
        if (stopId !== undefined) {
            const item = index.find(x => x.stop.id === stopId)
            if (item) return { status: 'found', matches: [item], reason: `Совпадение по коду павильона (${code})` }
        }
    }

    const qNorm = normalizeText(fullText)
    const qNameNorm = row.name ? normalizeText(row.name) : ''
    const qTokens = significantTokens(fullText)
    const qNameTokens = row.name ? significantTokens(row.name) : []
    const qStreets = extractStreetTokens(row.address ?? fullText)
    const qHouses = extractHouses(row.address ?? fullText)
    const qParity = detectParity(fullText)
    // Не-уличные токены запроса (собственно название объекта, например «Аврора», «Центр охраны материнства»)
    const qNonStreetTokens = qTokens.filter(t => !qStreets.some(st => tokenMatches(t, st)) && !/^\d+[а-я]?$/.test(t))

    const scored: { item: IndexedStop; score: number; houseMatch: boolean; houseConflict: boolean; nameCoverage: number; exactAddr: boolean }[] = []

    for (const item of index) {
        let score = 0

        // 1. Точное совпадение нормализованного названия или адреса
        if (qNameNorm && item.normName && qNameNorm === item.normName) score += 45
        else if (item.normName && item.normName.length >= 4 && qNorm.includes(item.normName)) score += 30

        const exactAddr = Boolean(item.normAddr && item.normAddr.length >= 8 && qNorm.includes(item.normAddr))
        if (exactAddr) score += 55

        // 2. Совпадение по ядру названия остановки (без «Магазин / Кинотеатр / ТРЦ / ЖК»)
        const nameBase = qNameTokens.length ? qNameTokens : qTokens
        const coreHits = tokenOverlap(item.coreNameTokens, nameBase)
        const nameCoverage = item.coreNameTokens.length ? coreHits / item.coreNameTokens.length : 0
        // Учитываем, если в запросе было собственное название объекта (например «Центр охраны материнства»),
        // а совпадение пошло только с названием улицы («Университетская» ↔ «Университет»)
        const matchedOnlyStreet = qNonStreetTokens.length > 0 && tokenOverlap(item.coreNameTokens, qNonStreetTokens) === 0
        if (item.coreNameTokens.length > 0 && coreHits > 0) {
            if (matchedOnlyStreet) {
                score += nameCoverage * 16
            } else {
                score += nameCoverage * 42
                if (nameCoverage === 1) score += 16
                if (nameCoverage === 1 && item.coreNameTokens.length >= 2) score += 8
            }
        }

        // 3. Совпадение по улице + номеру дома (критично для различения сторон дороги и синонимов названий!)
        const streetHits = tokenOverlap(qStreets, item.streetTokens)
        const houseMatch = qHouses.length > 0 && item.houses.length > 0 && qHouses.some(h => item.houses.includes(h))
        const houseConflict = qHouses.length > 0 && item.houses.length > 0 && !houseMatch

        if (streetHits > 0 && houseMatch) {
            score += 65
        } else if (streetHits > 0 && !houseConflict) {
            score += 18
        } else if (houseMatch && nameCoverage >= 0.5) {
            score += 35
        }

        // Если в списке указан конкретный дом на улице, а у кандидата другой дом — штрафуем
        if (houseConflict) score -= 32

        // 4. Совпадение по общим словам (ориентиры «со стороны сквера», «рыбников» и т.п.)
        const allHits = tokenOverlap(qTokens, item.allTokens)
        const qCoverage = qTokens.length ? allHits / qTokens.length : 0
        score += qCoverage * 22

        // 5. Чётность стороны (если указана во входной строке и определима у кандидата)
        if (qParity && item.parity) {
            if (qParity === item.parity) score += 12
            else score -= 12
        }

        // Небольшой бонус оснащённым остановкам при равном имени/адресе
        if (score >= 42 && (directory.camerasByStop.get(item.stop.id)?.length || item.stop.has_controller || item.stop.ip_address)) {
            score += 2
        }

        if (score >= 40) {
            scored.push({ item, score, houseMatch, houseConflict, nameCoverage, exactAddr })
        }
    }

    if (!scored.length) {
        return { status: 'not_found', matches: [], reason: 'Нет подходящей остановки в реестре' }
    }

    scored.sort((a, b) => b.score - a.score)
    const top = scored[0]

    // Если лучший кандидат сильно слабый или имеет конфликт дома без совпадения адреса — считаем не найденной
    if (top.score < 50 || (top.houseConflict && !top.exactAddr && top.score < 68)) {
        return { status: 'not_found', matches: [], reason: 'Нет точного совпадения по названию и адресу' }
    }

    // Ищем близких конкурентов (неоднозначность — например, обе стороны улицы при одинаковом адресе)
    const close = scored.filter(c => top.score - c.score <= 6 && c.score >= 50)
    if (close.length === 1) {
        const why = top.exactAddr || top.houseMatch ? 'Совпадение по адресу и названию' : 'Совпадение по названию'
        return { status: 'found', matches: [top.item], reason: why }
    }

    // Если среди близких только один имеет совпадение дома, а остальные нет — выбираем его
    const withHouse = close.filter(c => c.houseMatch || c.exactAddr)
    if (withHouse.length === 1) {
        return { status: 'found', matches: [withHouse[0].item], reason: 'Совпадение по адресу' }
    }

    return {
        status: 'ambiguous',
        matches: close.slice(0, 5).map(c => c.item),
        reason: `Подходит ${close.length} остановок`,
    }
}

export function reconcileStops(directory: Directory, rows: StopListRow[], now: number, source = 'список'): ReconcileResult {
    const index = buildIndex(directory)
    const items: ReconcileRowResult[] = []
    const summary = { found: 0, ambiguous: 0, not_found: 0, online: 0, partial: 0, offline: 0, no_equipment: 0 }

    for (const row of rows) {
        const res = scoreEntry(row, index, directory)
        if (res.status === 'found') {
            const stop = res.matches[0].stop
            const eq = stopEquipmentInfo(directory, stop, now)
            summary.found++
            if (eq.connectivity === 'В сети') summary.online++
            else if (eq.connectivity === 'Частично') summary.partial++
            else if (eq.connectivity === 'Не в сети') summary.offline++
            else summary.no_equipment++
            items.push({
                row_number: row.rowNumber,
                input: row.raw,
                match_status: 'found',
                match_label: 'Найдена',
                stop_id: stop.id,
                stop: stopLabel(stop),
                address: stop.address ?? null,
                connectivity: eq.connectivity,
                cameras: eq.camerasText,
                controller: eq.controllerText,
                offline_since: eq.offlineSince,
                offline_for: eq.offlineFor,
                note: res.reason,
            })
        } else if (res.status === 'ambiguous') {
            summary.ambiguous++
            const candidates: CandidateMatch[] = res.matches.map(m => {
                const eq = stopEquipmentInfo(directory, m.stop, now)
                return {
                    stop_id: m.stop.id,
                    stop: stopLabel(m.stop),
                    address: m.stop.address ?? null,
                    connectivity: eq.connectivity,
                    cameras_online: eq.camerasOnline,
                    cameras_total: eq.camerasTotal,
                    controller_status: eq.controllerText,
                    offline_for: eq.offlineFor,
                }
            })
            const candSummary = candidates
                .map(c => `${c.stop} [${c.connectivity}${c.offline_for ? `, простой ${c.offline_for}` : ''}] (id ${c.stop_id})`)
                .join('; ')
            items.push({
                row_number: row.rowNumber,
                input: row.raw,
                match_status: 'ambiguous',
                match_label: 'Неоднозначна',
                stop_id: null,
                stop: null,
                address: null,
                connectivity: null,
                cameras: null,
                controller: null,
                offline_since: null,
                offline_for: null,
                note: `${res.reason}: ${candSummary}`,
                candidates,
            })
        } else {
            summary.not_found++
            items.push({
                row_number: row.rowNumber,
                input: row.raw,
                match_status: 'not_found',
                match_label: 'Не найдена',
                stop_id: null,
                stop: null,
                address: null,
                connectivity: null,
                cameras: null,
                controller: null,
                offline_since: null,
                offline_for: null,
                note: res.reason,
            })
        }
    }

    const table: ChatTable = {
        title: `Сверка списка остановок (${source})`,
        columns: ['№', 'Строка из списка', 'Сверка', 'Остановка в системе', 'Адрес в системе', 'Статус связи', 'Камеры', 'Контроллер', 'Простой', 'Примечание'],
        rows: items.map(item => [
            item.row_number,
            item.input,
            item.match_label,
            item.stop ?? '—',
            item.address ?? '—',
            item.connectivity ?? '—',
            item.cameras ?? '—',
            item.controller ?? '—',
            item.offline_for ?? '—',
            item.note,
        ]),
        note: `Всего строк: ${items.length}. Найдено: ${summary.found} (в сети: ${summary.online}, частично: ${summary.partial}, не в сети: ${summary.offline}, без оборудования: ${summary.no_equipment}), неоднозначных: ${summary.ambiguous}, не найдено: ${summary.not_found}.`,
    }

    return {
        as_of: localTime(now),
        source,
        total: items.length,
        summary,
        items,
        table,
    }
}
