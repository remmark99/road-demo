import type { SelectedBusStop } from "./bus-stop-modal"

type StopClusterListProps = {
  stops: SelectedBusStop[]
  onSelect: (stop: SelectedBusStop) => void
}

function getStopStatus(sensors: SelectedBusStop["sensor_data"]) {
  if (sensors?.has_equipment === false) return { color: "bg-blue-500", label: "Без оборудования" }
  if (sensors?.incident) return { color: "bg-red-500", label: "Инцидент" }

  switch (sensors?.activity_status) {
    case "active":
      return { color: "bg-green-500", label: "Активна" }
    case "partial":
      return { color: "bg-yellow-500", label: "Частично активна" }
    default:
      return { color: "bg-gray-400", label: "Нет данных" }
  }
}

function StopRow({ stop, onSelect }: { stop: SelectedBusStop; onSelect: StopClusterListProps["onSelect"] }) {
  const { color, label } = getStopStatus(stop.sensor_data)
  const name = stop.name?.trim() || "Остановка"
  const address = stop.address?.trim()

  return (
    <button
      type="button"
      className="flex min-h-10 w-full cursor-pointer items-start gap-2.5 rounded-md px-3 py-2 text-left text-sm leading-5 hover:bg-muted focus-visible:bg-muted"
      onClick={() => onSelect(stop)}
    >
      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${color}`} title={label}>
        <span className="sr-only">{label}</span>
      </span>

      <span className="min-w-0 break-words">
        <span className="block font-medium">{name}</span>
        {address && <span className="block text-xs text-muted-foreground">{address}</span>}
      </span>
    </button>
  )
}

export function StopClusterList({ stops, onSelect }: StopClusterListProps) {
  return (
    <div className="w-72 max-w-[85vw]">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <span className="text-sm font-semibold">Остановки</span>
        <span className="text-xs tabular-nums text-muted-foreground">{stops.length}</span>
      </div>

      <div className="max-h-64 overflow-y-auto overscroll-contain p-1">
        {stops.map(stop => <StopRow key={stop.id} stop={stop} onSelect={onSelect} />)}
      </div>
    </div>
  )
}
