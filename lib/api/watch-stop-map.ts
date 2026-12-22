import {fetchBusStopsGeoJSON, STOP_STATUS_REFRESH_MS, type BusStopsGeoJSON} from './bus-stops'

import {onStopActivationChanged} from '../stop-activation-events'

export function watchStopMap(apply: (data: BusStopsGeoJSON) => void, read = fetchBusStopsGeoJSON) {
    let version = 0
    const load = async (force = false) => {
        const request = ++version
        const data = await read(force)
        if (version === request) apply(data)
    }
    const poll = () => { if (document.visibilityState === 'visible') void load() }
    const unsubscribe = onStopActivationChanged(() => { void load(true) })
    const interval = setInterval(poll, STOP_STATUS_REFRESH_MS)
    document.addEventListener('visibilitychange', poll)
    void load()
    return () => {
        ++version
        unsubscribe()
        clearInterval(interval)
        document.removeEventListener('visibilitychange', poll)
    }
}
