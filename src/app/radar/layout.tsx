import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Toaster } from "sonner";

// Job Radar's own frame: no rounded #shell and no footer (src/components/layout/SiteShell skips
// both for /radar), just the page and the toasts its reveal / copy / dismiss actions raise.
export const metadata: Metadata = {
  title: "Job Radar",
  robots: { index: false, follow: false },
};

export default function RadarLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <Toaster theme="dark" position="top-center" richColors closeButton />
    </>
  );
}
