import "leaflet/dist/leaflet.css";
import "./radar.css";
import { cookies } from "next/headers";
import Link from "next/link";
import { SESSION_COOKIE, verifySession } from "@/lib/radar/session";
import RadarShell from "./RadarShell";
import { RADAR_PREPAINT } from "./takeover";

// Job Radar: a map of live jobs and recruiters across India, full bleed under the navbar (no #shell,
// no footer: src/components/layout/SiteShell). Signed in through /api/auth/callback (a short-lived
// JWT from HFT exchanged for our own session cookie); without a valid session the page explains how
// to get one and loads nothing. The page renders no data itself: the client walks /api/radar/jobs
// and /api/radar/hrs (shared Redis snapshots), so opening it reads nothing from the database.
export const dynamic = "force-dynamic";

const AUTH_MESSAGE: Record<string, string> = {
  expired: "That sign-in link has expired. Open Job Radar again from your HFT dashboard.",
  invalid: "That sign-in link is not valid. Open Job Radar again from your HFT dashboard.",
  rate_limited: "Too many sign-in attempts. Wait a minute and try again.",
};

export default async function RadarPage({ searchParams }: { searchParams: Promise<{ auth?: string | string[] }> }) {
  const sub = verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  if (!sub) {
    const sp = await searchParams;
    const reason = typeof sp.auth === "string" ? sp.auth : "";
    return (
      <main className="mx-auto mt-[76px] flex w-full max-w-xl flex-1 flex-col items-center justify-center px-4 py-16 text-center">
        <h1 className="text-2xl font-extrabold tracking-tight text-ink-900 dark:text-white">Job Radar</h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-500 dark:text-dark-text-muted">
          {AUTH_MESSAGE[reason] ?? "Job Radar opens from your HFT dashboard. Sign in there and choose Job Radar to continue."}
        </p>
        <Link href="/" className="mt-6 text-sm font-semibold text-brand-600 underline-offset-4 hover:underline">
          Back to the home page
        </Link>
      </main>
    );
  }

  return (
    <div className="radar-page">
      {/* Dark before the map paints on a full load (./takeover). Constant text. */}
      <script dangerouslySetInnerHTML={{ __html: RADAR_PREPAINT }} />
      {/* No visible heading: the filter bar and map start right under the navbar. */}
      <h1 className="radar-sr">Job Radar: live jobs across India</h1>
      <RadarShell />
    </div>
  );
}
