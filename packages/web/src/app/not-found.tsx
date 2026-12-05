"use client";
// The 404 page (static export: 404.html, served for any path that was not built). It runs in the browser, so it can
// read the path and, when it recognises one (an epoch opened after the build, a seller name), link to the live route.
import Link from "next/link";
import { useEffect, useState } from "react";
import { notFoundHint } from "@/lib/config";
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
      <p className="mt-2 text-muted">There is no page at this address.</p>
      {hint && (
        <p className="mt-3">
          The page you may be looking for:{" "}
          <Link href={hint.href} className="link">
            {hint.label}
          </Link>
        </p>
      )}
      <p className="mt-4">
        <Link href="/#cls-h" className="link">
          Back to the results
        </Link>
      </p>
    </div>
  );
}
