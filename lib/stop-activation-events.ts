export const activationChanged = 'stop-activation-changed'
export function onStopActivationChanged(refresh: () => void) {
    const storage = (event: StorageEvent) => { if (event.key === activationChanged) refresh() }
    window.addEventListener(activationChanged, refresh)
    window.addEventListener('storage', storage)
    return () => {
        window.removeEventListener(activationChanged, refresh)
        window.removeEventListener('storage', storage)
    }
}

/** Notify consumers to reread scope; never broadcast IDs or permissions. */
export function notifyStopActivationChanged() {
    window.dispatchEvent(new window.Event(activationChanged))
    try { window.localStorage.setItem(activationChanged, `${Date.now()}:${Math.random()}`) } catch { /* Storage may be disabled. */ }
}
