"use client";
// Last line of defence: a render error (for example a malformed cached value) never leaves a dead page. The cache
// is cleared so the retry really reads the chain again.
import { useEffect } from "react";
import { clearCache } from "@/lib/cache";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.warn(error);
    clearCache();
  }, [error]);
  return (
    <div role="alert" className="max-w-3xl rounded-md border border-liable/50 bg-liable-soft p-4 text-sm">
      <p className="font-semibold text-liable-ink">This page could not be drawn.</p>
      <p className="mt-1 break-words text-ink/80">{String(error?.message ?? error).slice(0, 300)}</p>
      <p className="mt-1 text-muted">The local cache has been cleared; a retry reads everything from the chain again.</p>
      <button
        type="button"
        onClick={() => {
          clearCache();
          reset();
        }}
        className="mt-3 rounded border border-line bg-surface px-3 py-1.5 font-medium hover:bg-sunken"
      >
        Retry
      </button>
    </div>
  );
}
