// After several wrong passwords, sign-in pauses on this device for a while.
// Supabase limits attempts per internet address by itself. A lock on the
// account would need a paid hook there, and would let anyone lock out a person
// whose email they know.

const KEY = 'sf_signin_failures';
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60_000;
const PAUSE_MS = 5 * 60_000;

/** Recent wrong passwords per email (as a short code, not the address). */
type Failures = Record<string, number[]>;

function codeFor(email: string): string {
  let hash = 5381;
  for (const char of email.trim().toLowerCase()) hash = (hash * 33 + char.codePointAt(0)!) | 0;
  return hash.toString(36);
}

function read(): Failures {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Failures;
    const recent = Object.entries(stored)
      .map(([code, times]) => [code, times.filter((t) => Math.abs(Date.now() - t) < WINDOW_MS)] as const)
      .filter(([, times]) => times.length > 0);
    return Object.fromEntries(recent);
  } catch {
    return {};
  }
}

function write(failures: Failures): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(failures));
  } catch {
    // storage blocked: Supabase's own limit still applies
  }
}

/** Minutes left before this email can try again here; 0 when it can now. */
export function pauseLeft(email: string): number {
  const times = read()[codeFor(email)] ?? [];
  if (times.length < MAX_FAILURES) return 0;
  return Math.max(0, Math.ceil((times.at(-1)! + PAUSE_MS - Date.now()) / 60_000));
}

export function recordFailure(email: string): void {
  const failures = read();
  const code = codeFor(email);
  // After a pause, counting starts again.
  const before = (failures[code]?.length ?? 0) >= MAX_FAILURES ? [] : (failures[code] ?? []);
  write({ ...failures, [code]: [...before, Date.now()] });
}

export function clearFailures(email: string): void {
  const failures = read();
  delete failures[codeFor(email)];
  write(failures);
}
