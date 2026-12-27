/**
 * Live progress while a course's modules are being made.
 *
 * Sent as a broadcast on the student's private Realtime channel
 * ("user:<id>", the same one the database triggers use), so the
 * "Creating your course" overlay can say what is happening while it waits.
 * The message is matched to the request by progress_id: the app sends one
 * with the request and ignores messages for other requests.
 *
 * Mirrored by CourseProgress in client/src/lib/realtime.ts.
 */
import { createLogger } from '../lib/logger.js';

const log = createLogger('progress');

export type CourseProgress =
  | { kind: 'split'; modules: number; untitled: number }
  | { kind: 'titled'; modules: number }
  | { kind: 'paper' }
  | { kind: 'notes'; topics: number; done: number }
  /** A rebuild started one of the course's sources */
  | { kind: 'source'; index: number; total: number; filename: string; sourceKind: 'notes' | 'past_paper' }
  /** A rebuild finished one source (modules made from it) */
  | { kind: 'sourceDone'; index: number; modules: number }
  /** A rebuild is replacing the course's modules */
  | { kind: 'saving' };

/** Fire and forget: a missed message only leaves the overlay's generic text. */
export function publishCourseProgress(
  userId: string,
  courseId: string,
  progressId: string | undefined,
  progress: CourseProgress
): void {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !progressId) return;

  void fetch(`${url.replace(/\/+$/, '')}/realtime/v1/api/broadcast`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      messages: [
        {
          topic: `user:${userId}`,
          event: 'course_progress',
          payload: { course_id: courseId, progress_id: progressId, progress },
          private: true,
        },
      ],
    }),
  })
    .then((res) => {
      if (!res.ok) {
        log.debug(`Progress message not sent (${res.status})`);
        res.body?.cancel().catch(() => {});
      }
    })
    .catch((err) => log.debug(`Progress message not sent: ${err instanceof Error ? err.message : err}`));
}
