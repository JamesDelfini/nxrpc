/** Schedules a timeout that does not keep the Node/Electron event loop alive during shutdown. */
export function scheduleUnrefTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(callback, delayMs);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    timer.unref();
  }
  return timer;
}
