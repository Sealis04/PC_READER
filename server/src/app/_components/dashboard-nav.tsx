"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// The dashboard links. Hidden on the public /download page, which is reachable without Cloudflare Access.
export function DashboardNav() {
  const path = usePathname();
  if (path === "/download" || path.startsWith("/download/")) return null;
  return (
    <nav>
      <Link href="/devices">Devices</Link>
      <Link href="/it-pin">IT PIN</Link>
      <Link href="/fields">Fields</Link>
      <Link href="/updates">App updates</Link>
      <Link href="/settings">Settings</Link>
    </nav>
  );
}
