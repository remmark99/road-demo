type StopRow = {
  id?: number | string
  name?: string | null
  address?: string | null
  has_equipment?: boolean
  incident?: boolean
  activity_status?: string
}

function status(stop: StopRow) {
  if (stop.has_equipment === false) return ['bg-blue-500', 'Без оборудования']
  if (stop.incident) return ['bg-red-500', 'Инцидент']
  if (stop.activity_status === 'active') return ['bg-green-500', 'Активна']
  if (stop.activity_status === 'partial') return ['bg-yellow-500', 'Частично активна']
  return ['bg-gray-400', 'Нет данных']
}

export function createStopClusterList<T extends StopRow>(stops: T[], onSelect: (stop: T) => void) {
  const root = document.createElement('div')
  root.className = 'min-w-48 p-2'
  const heading = document.createElement('div')
  heading.className = 'mb-2 border-b pb-1 text-sm font-bold'
  heading.textContent = `Остановки (${stops.length}):`
  const list = document.createElement('div')
  list.className = 'max-h-64 space-y-1 overflow-y-auto'
  root.append(heading, list)
  for (const stop of stops) {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'flex w-full items-start gap-2 rounded p-1.5 text-left text-xs hover:bg-muted focus-visible:bg-muted'
    const [color, label] = status(stop)
    const dot = document.createElement('span')
    dot.className = `mt-1 h-2 w-2 shrink-0 rounded-full ${color}`
    dot.title = label
    const text = document.createElement('span')
    text.className = 'min-w-0 break-words'
    const name = document.createElement('span')
    name.className = 'block font-medium'
    name.textContent = stop.name?.trim() || 'Остановка'
    const details = document.createElement('span')
    details.className = 'block text-muted-foreground'
    details.textContent = [stop.address?.trim(), `ID: ${stop.id}`].filter(Boolean).join(' · ')
    text.append(name, details)
    row.append(dot, text)
    row.setAttribute('aria-label', `${name.textContent}, ${label}, ${details.textContent}`)
    row.addEventListener('click', () => onSelect(stop))
    list.append(row)
  }
  return root
}
