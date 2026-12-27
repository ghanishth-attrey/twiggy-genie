export type Slot = 'breakfast' | 'lunch' | 'snack' | 'dinner' | 'late';
const INDIA_MS = 330 * 60_000;
/** The part of the day in India, no matter where the server is. */
export function slotAt(when: Date): Slot {
  const hour = new Date(when.getTime() + INDIA_MS).getUTCHours();
  if (hour < 6 || hour >= 23) return 'late';
  return hour < 11 ? 'breakfast' : hour < 16 ? 'lunch' : hour < 19 ? 'snack' : 'dinner';
}
/** "8:05 pm" in India, for telling two orders apart. */
export const clock = (iso: string) =>
  new Date(iso)
    .toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })
    .toLowerCase()
    .replace(/\s/g, ' ');
