import { formatDistanceToNow } from 'date-fns';

/** "3 days ago", or a fallback for missing/invalid dates. */
export function timeAgo(date: string | null | undefined, fallback = '—'): string {
  if (!date) return fallback;
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return fallback;
  return formatDistanceToNow(d, { addSuffix: true });
}

/** Text colour for a 0–100 score: green when strong, amber when shaky, red when weak. */
export function scoreTone(score: number): string {
  if (score >= 80) return 'text-emerald-600';
  if (score >= 60) return 'text-amber-600';
  return 'text-red-600';
}

/** Bar colour matching scoreTone. */
export function scoreBarTone(score: number): string {
  if (score >= 80) return 'bg-emerald-500';
  if (score >= 60) return 'bg-amber-500';
  return 'bg-red-500';
}

/** Safe 0–100 percentage; 0 when the total is 0. */
export function percent(part: number, total: number): number {
  if (!total) return 0;
  return Math.min(100, Math.max(0, (part / total) * 100));
}
