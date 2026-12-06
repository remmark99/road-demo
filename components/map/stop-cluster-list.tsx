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
  const details = [stop.address?.trim(), `ID: ${stop.id}`].filter(Boolean).join(" · ")

  return (
    <button
      type="button"
      className="flex w-full items-start gap-2 rounded p-1.5 text-left text-xs hover:bg-muted focus-visible:bg-muted"
      onClick={() => onSelect(stop)}
    >
      <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${color}`} title={label}>
        <span className="sr-only">{label}</span>
      </span>

      <span className="min-w-0 break-words">
        <span className="block font-medium">{name}</span>
        <span className="block text-muted-foreground">{details}</span>
      </span>
    </button>
  )
}

export function StopClusterList({ stops, onSelect }: StopClusterListProps) {
  return (
    <div className="min-w-48 p-2">
      <div className="mb-2 border-b pb-1 text-sm font-bold">Остановки ({stops.length}):</div>

      <div className="max-h-64 space-y-1 overflow-y-auto">
        {stops.map(stop => <StopRow key={stop.id} stop={stop} onSelect={onSelect} />)}
      </div>
    </div>
  )
}
