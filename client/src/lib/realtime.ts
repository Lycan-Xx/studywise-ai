import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabase';

/**
 * Live updates from the database (migration 20261208100000_live_updates.sql).
 *
 * When background work finishes, a database trigger sends a tiny message on
 * the user's private channel "user:<id>"; screens then fetch only what changed
 * instead of asking the server every few seconds.
 *
 * The connection is opened only while a screen is waiting for something and
 * closed 30 s after the last one stops, to save data and battery (and stay
 * well inside Supabase's connection limits). Screens keep a slow check as a
 * safety net, and fall back to their normal checking if this can't connect.
 */
export type LiveEvent =
  | { type: 'module_formatted'; courseId: string; moduleId: string; status: string }
  | { type: 'analysis_ready'; testId: string; resultId: string; status: string }
  | { type: 'course_progress'; courseId: string; progressId: string; progress: CourseProgress }
  /** (Re)connected: anything that happened while disconnected was missed */
  | { type: 'connected' };

/**
 * What the server is doing while it makes a course's modules. Sent by the
 * course routes (mirror of server/services/CourseProgress.ts).
 */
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

const IDLE_CLOSE_MS = 30_000;

const handlers = new Set<(e: LiveEvent) => void>();
const statusWatchers = new Set<() => void>();
let userId: string | null = null;
let channel: RealtimeChannel | null = null;
let connected = false;
let holders = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function setConnected(value: boolean) {
  if (connected === value) return;
  connected = value;
  statusWatchers.forEach((w) => w());
}

function emit(e: LiveEvent) {
  handlers.forEach((h) => {
    try {
      h(e);
    } catch (err) {
      console.error('Live update handler failed:', err);
    }
  });
}

async function connect() {
  if (channel || !userId) return;
  const forUser = userId;
  try {
    await supabase.realtime.setAuth(); // private channels check the user's token
  } catch {
    // connecting below fails and screens keep checking on their own
  }
  if (channel || userId !== forUser || holders === 0) return;

  channel = supabase
    .channel(`user:${forUser}`, { config: { private: true } })
    .on('broadcast', { event: 'module_formatted' }, ({ payload }) =>
      emit({ type: 'module_formatted', courseId: payload?.course_id, moduleId: payload?.module_id, status: payload?.status })
    )
    .on('broadcast', { event: 'analysis_ready' }, ({ payload }) =>
      emit({ type: 'analysis_ready', testId: payload?.test_id, resultId: payload?.result_id, status: payload?.status })
    )
    .on('broadcast', { event: 'course_progress' }, ({ payload }) => {
      if (payload?.progress) {
        emit({
          type: 'course_progress',
          courseId: payload.course_id,
          progressId: payload.progress_id,
          progress: payload.progress as CourseProgress,
        });
      }
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        setConnected(true);
        emit({ type: 'connected' });
      } else {
        // CHANNEL_ERROR, TIMED_OUT or CLOSED: the client retries by itself
        setConnected(false);
      }
    });
}

async function disconnect() {
  const old = channel;
  channel = null;
  setConnected(false);
  if (old) await supabase.removeChannel(old).catch(() => {});
}

/** Called on sign-in, sign-out and account switch */
export function setLiveUser(id: string | null) {
  if (id === userId) return;
  userId = id;
  void disconnect().then(() => {
    if (holders > 0) void connect();
  });
}

function hold(): () => void {
  holders++;
  clearTimeout(idleTimer);
  void connect();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders--;
    if (holders === 0) idleTimer = setTimeout(() => void disconnect(), IDLE_CLOSE_MS);
  };
}

function useConnected(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      statusWatchers.add(onChange);
      return () => statusWatchers.delete(onChange);
    },
    () => connected
  );
}

/**
 * Receive live updates while `active` is true. Returns whether they are
 * actually arriving, so the screen can check less often.
 */
export function useLiveUpdates(active: boolean, onEvent: (e: LiveEvent) => void): boolean {
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    if (!active) return;
    const listener = (e: LiveEvent) => handler.current(e);
    handlers.add(listener);
    const release = hold();
    return () => {
      handlers.delete(listener);
      release();
    };
  }, [active]);

  const isConnected = useConnected();
  return active && isConnected;
}
