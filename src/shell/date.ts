const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const two = (n: number) => String(n).padStart(2, '0');

/** The AmigaDOS way to write a moment: "04-Dec-26 10:02:11", in local time. */
export function formatDate(ms: number): string {
  const d = new Date(ms);
  const date = `${two(d.getDate())}-${MONTHS[d.getMonth()]}-${two(d.getFullYear() % 100)}`;
  return `${date} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** The same with the day of the week in front, as the `date` command prints it: "Friday 04-Dec-26 10:02:11". */
export function formatDateWithDay(ms: number): string {
  return `${DAYS[new Date(ms).getDay()]} ${formatDate(ms)}`;
}

/** How long something has run: "0:07", "12:34", "1:02:03". */
export function formatRunTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = two(total % 60);
  return h > 0 ? `${h}:${two(m)}:${s}` : `${m}:${s}`;
}
