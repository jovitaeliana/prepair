// The app's clock for ranked play: attempt times, calendar days for due work, game deadlines and
// rank defence. PREPAIR_CLOCK_OFFSET_MS shifts it, read on every call, so a test can move the
// app through days by setting it in main (electronApp.evaluate) without a relaunch.

/** Epoch milliseconds, shifted by PREPAIR_CLOCK_OFFSET_MS when it is set. */
export function now(): number {
  const offset = Number(process.env.PREPAIR_CLOCK_OFFSET_MS ?? 0);
  return Date.now() + (Number.isFinite(offset) ? offset : 0);
}

/** The start of the local calendar day `at` falls in. */
export function startOfDay(at: number): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** The start of the next local calendar day after `at`. */
export function nextDay(at: number): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

/** Whole local calendar days from `from` to `to`: 1 from late today to early tomorrow. */
export function daysBetween(from: number, to: number): number {
  const day = (at: number) => {
    const d = new Date(at);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  };
  return day(to) - day(from);
}
