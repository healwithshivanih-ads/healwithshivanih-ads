"use client";

/**
 * The "no internet" line under the header of the new app.
 *
 * With a course switched on, the app opens from the copy kept on the phone
 * (app-sw.js), and it looks exactly like the live app. Round 5b testers
 * (5 Dec 2026, all eight) could not tell whether they were seeing old data or
 * whether a tick made on a train had been kept. This says so, plainly, only
 * while the phone reports no connection, and goes away by itself when it is
 * back. Ticks made meanwhile stay on the phone and are re-sent then
 * (daily-ticks.ts keeps the last unsent day).
 */

import { useEffect, useState } from "react";

export function useOnline(): boolean {
  // Start "online" so the server render and the first client render agree;
  // the effect corrects it straight away.
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const sync = () => setOnline(typeof navigator === "undefined" || navigator.onLine !== false);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  return online;
}

export function SqOfflineNote() {
  const online = useOnline();
  if (online) return null;
  return (
    <p className="sq-offline" role="status">
      <b>No internet.</b> You are seeing the copy saved on this phone. Ticks are kept here and sent when you are back online.
    </p>
  );
}
