import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import maplibregl from "maplibre-gl"

import type { SelectedBusStop } from "./bus-stop-modal"
import { StopClusterList } from "./stop-cluster-list"

export type StopCluster = {
  map: maplibregl.Map
  coordinates: [number, number]
  stops: SelectedBusStop[]
}

type StopClusterPopupProps = {
  cluster: StopCluster
  onClose: () => void
  onSelect: (stop: SelectedBusStop) => void
}

export function StopClusterPopup({ cluster, onClose, onSelect }: StopClusterPopupProps) {
  // MapLibre positions this container; React owns everything inside it.
  const [container] = useState(() => document.createElement("div"))

  useEffect(() => {
    const popup = new maplibregl.Popup({
      className: "stop-cluster-popup",
      closeButton: false,
      closeOnClick: true,
      maxWidth: "min(18rem, 85vw)",
    })
      .setDOMContent(container)
      .setLngLat(cluster.coordinates)
      .addTo(cluster.map)

    popup.on("close", onClose)

    return () => {
      popup.off("close", onClose)
      popup.remove()
    }
  }, [cluster, container, onClose])

  return createPortal(<StopClusterList stops={cluster.stops} onSelect={onSelect} />, container)
}
