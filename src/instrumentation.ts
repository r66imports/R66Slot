// Next.js instrumentation — runs once when the server starts.
export async function register() {
  // Production server only: a local `next dev` must never scan supplier sites on a schedule.
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NODE_ENV === 'production') {
    const { startAutoScanScheduler } = await import('@/lib/catalogue-auto-scan-runner')
    startAutoScanScheduler()
  }
}
