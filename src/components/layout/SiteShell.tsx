"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** Routes that fill the viewport under the navbar themselves: no rounded #shell, no footer. */
const BARE_PREFIXES = ["/radar"];

/**
 * The rounded page shell every page renders inside, with the footer at its foot, except the
 * full-bleed routes above (Job Radar), which get their children only.
 */
export default function SiteShell({ children, footer }: { children: ReactNode; footer: ReactNode }) {
  const pathname = usePathname() ?? "";
  if (BARE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return <>{children}</>;
  return (
    <div
      id="shell"
      className="mx-auto mt-[76px] w-full max-w-[1440px] flex-1 overflow-x-clip bg-page transition-colors duration-300"
    >
      {children}
      {footer}
    </div>
  );
}
