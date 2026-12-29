import { ToolInputError } from './args'
import { CHART_TOOL } from './chart-presets'
import { REPORT_TOOL } from './report-tool'
import { VECTOR_TOOLS, runVectorTool, type VectorTool, type VectorToolContext } from './tools'

/**
 * MCP «Вектор города»: только чтение данных остановочных павильонов Сургута.
 *
 * Как у тендерной системы: обычный JSON-RPC через POST, каждый вызов —
 * один JSON-ответ (Streamable HTTP это допускает), без сессий и SSE.
 * Тот же реестр инструментов вызывает ИИ-ассистент сайта напрямую.
 */

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const

export const INSTRUCTIONS = `Платформа «Вектор города», модуль «Остановочные павильоны» города Сургута: камеры с видеоаналитикой и контроллеры с датчиками на остановках.
Время — Сургут (UTC+5). Все инструменты только читают данные.

Что реально есть на сайте (других вкладок и кнопок не существует — ничего не выдумывай):
- Карта (главная, «/»): остановки на карте, статусы камер и датчиков, прямой эфир камер в реальном времени и блок «Недавние события» (фотокадры). Вкладки «Архив», «Записи», календаря видеозаписей и кнопки «Скачать видео» на платформе НЕТ — платформа не хранит видеоархив и не предоставляет к нему доступ.
- Уведомления («/notifications»): лента событий видеоаналитики (курение, лежачие, оставленные предметы, собаки, урны, открытые двери, вандализм) и событий датчиков/связи с фотокадрами и фильтрами по остановке и периоду.
- Аналитика («/analytics»): сводки, тепловые карты, пассажиропоток, температура/влажность, надёжность связи, выгрузка таблиц в Excel.
- ИИ-ассистент («/ai-assistant»): вопросы по данным, графики, отчёты (PDF/Excel/Word), сверка списков остановок (Excel/CSV/текст), деловые тексты.
- Настройки («/settings»): уведомления в MAX и на почту, расписание сводных отчётов.

Готовые сценарии.
1. «Как дела / что происходит / сводка»: system_overview, затем при необходимости stop_conditions(level=problems) и equipment_status.
2. «Что не работает / что не в сети»: equipment_status (сейчас; сколько устройство уже не в сети — поле duration), equipment_outages (за период, самые долгие простои; downtime там не больше длины периода, а сколько устройство не в сети подряд — offline_for).
3. «Расскажи про остановку N»: get_stop(stop="название или id"). Если название неоднозначно, инструмент вернёт список с id — выбери нужную.
4. «Сколько было лежачих / курящих / где чаще / события по остановке за даты»: security_events с периодом; group_by=stop, day или hour_of_day.
5. «Где холодно / влажно / нарушения норм»: stop_climate (sort=coldest/warmest/most_humid; out_of_norm=temperature или humidity — только остановки, где этот показатель вне нормы) и stop_conditions.
6. «Урны»: bin_episodes (status=open — только актуально переполненные сейчас, подтверждённые за последние 24 ч).
7. «Сколько людей / загруженность»: passenger_load — это люди в кадре, а не уникальные пассажиры.
8. «По микрорайонам»: districts_summary.
9. «Сверь список остановок / проверь по Excel, в сети ли остановки»: reconcile_stops — построчная сверка с реестром (найдена / неоднозначна / не найдена и статус связи).
10. «Сделай отчёт / сводку для руководства / документ / выгрузку»: сначала данные (обычно system_overview и 1–3 инструмента по теме запроса за его период), затем один вызов create_report с периодом from/to. Таблицы в отчёт добавляй полем table раздела, а не текстом.
11. «Нарисуй график / диаграмму / динамику / сравни / доли»: create_chart — вид графика chart и форма type (bar, hbar, stacked, line, area, pie, donut). Цифры сервер берёт из базы сам.
12. «Покажи видеоархив / открой архив / запись с камеры за дату»: сразу прямо скажи, что платформа не хранит видеоархив и не предоставляет доступ к видеозаписям (в окне камеры есть только прямой эфир и недавние события с фото). Не обещай архив и не выдумывай вкладки «Архив» или «Записи»; предложи посмотреть доступные события по этой остановке за нужный период.

Правила ответа: только цифры из инструментов, без догадок; если данных нет — так и скажи. Длительности называй по готовым полям duration и downtime («70 сут 4 ч»), минуты в сутки и часы сам не пересчитывай. Называй остановки по имени и направлению, время — по Сургуту.
Периоды: from/to в формате YYYY-MM-DD (день по Сургуту) или ISO 8601; «вчера» — from и to на вчерашнюю дату.`

/** Инструменты данных, графики и оформление отчёта. */
export const ALL_VECTOR_TOOLS: VectorTool[] = [...VECTOR_TOOLS, CHART_TOOL, REPORT_TOOL]

const TOOL_LIST = ALL_VECTOR_TOOLS.map(tool => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: { title: tool.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}))

export function listVectorTools() {
    return TOOL_LIST
}

export class RpcError extends Error {
    constructor(public code: number, message: string) { super(message) }
}

export interface ToolCallResult {
    isError?: boolean
    content: { type: 'text'; text: string }[]
}

/** Вызов инструмента: ошибки параметров — понятным текстом модели, внутренние — без подробностей. */
export async function callVectorTool(ctx: VectorToolContext, name: string, args: unknown): Promise<ToolCallResult> {
    const tool = ALL_VECTOR_TOOLS.find(t => t.name === name)
    if (!tool) throw new RpcError(-32602, 'Неизвестный инструмент')
    if (args !== undefined && args !== null && (typeof args !== 'object' || Array.isArray(args))) {
        return { isError: true, content: [{ type: 'text', text: 'Параметры инструмента должны быть объектом' }] }
    }
    try {
        const result = await runVectorTool(ctx, tool, (args ?? {}) as Record<string, unknown>)
        return { content: [{ type: 'text', text: JSON.stringify(result) }] }
    } catch (error) {
        if (error instanceof ToolInputError) return { isError: true, content: [{ type: 'text', text: error.message }] }
        console.error(`mcp tool ${name} failed:`, error instanceof Error ? error.message : 'unknown error')
        return { isError: true, content: [{ type: 'text', text: 'Внутренняя ошибка «Вектора города». Попробуйте позже или сузьте запрос.' }] }
    }
}

export async function handleVectorRpc(ctx: VectorToolContext, method: unknown, params: Record<string, unknown>) {
    if (method === 'initialize') {
        const requested = params.protocolVersion
        return {
            protocolVersion: PROTOCOL_VERSIONS.includes(requested as typeof PROTOCOL_VERSIONS[number]) ? requested : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'vector-city', title: 'Вектор города', version: '1.0.0' },
            instructions: INSTRUCTIONS,
        }
    }
    if (method === 'ping') return {}
    if (method === 'tools/list') return { tools: TOOL_LIST }
    if (method === 'tools/call') {
        if (typeof params.name !== 'string') throw new RpcError(-32602, 'Неизвестный инструмент')
        return callVectorTool(ctx, params.name, params.arguments)
    }
    throw new RpcError(-32601, 'Метод не поддерживается')
}
