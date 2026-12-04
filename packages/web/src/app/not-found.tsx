"use client";
// The 404 page (static export: 404.html, served for any path that was not built). It runs in the browser, so it can
// read the path and point to the live route that serves it (an epoch opened after the build, a seller name).
import Link from "next/link";
import { useEffect, useState } from "react";
import { BASE_PATH, notFoundHint } from "@/lib/config";
import { useTabTitle } from "@/components/ui";

export default function NotFound() {
  useTabTitle("Not found · Bellwether");
  const [hint, setHint] = useState<{ href: string; label: string } | null>(null);
  useEffect(() => {
    setHint(notFoundHint(window.location.pathname));
  }, []);
  return (
    <div className="max-w-xl">
      <h1 className="font-serif text-3xl">Not found</h1>
      <p className="mt-2 text-muted">This page was not built with the site.</p>
      {hint && (
        <p className="mt-3">
          <Link href={hint.href} className="link">
            {hint.label}
          </Link>
        </p>
      )}
      <p className="mt-3 text-sm text-muted">
        Epochs opened after the build are read live at <code className="break-words font-mono">{BASE_PATH}/epoch/?vault=0x…&amp;n=N</code>, and any
        seller name at <code className="break-words font-mono">{BASE_PATH}/seller/?name=…</code>.
      </p>
      <p className="mt-4">
        <Link href="/#cls-h" className="link">
          Back to the results
        </Link>
      </p>
    </div>
  );
}
