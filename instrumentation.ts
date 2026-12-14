export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const tasks = await import('./instrumentation.node')
        await tasks.register()
    }
}
