import Link from "next/link";

export default function NotFound() {
  return (
    <div className="max-w-xl">
      <h1 className="font-serif text-3xl">Not found</h1>
      <p className="mt-2 text-muted">
        This page was not generated when the site was built. A new epoch can be opened at{" "}
        <code className="font-mono">/epoch/?vault=0x…&amp;n=N</code>.
      </p>
      <p className="mt-4">
        <Link href="/" className="link">
          Back to the classes
        </Link>
      </p>
    </div>
  );
}
