const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
export const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

export function dayName(time: number): string {
  const startOfDay = (date: Date) => new Date(date).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(new Date()) - startOfDay(new Date(time))) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return dayFormat.format(time);
}
