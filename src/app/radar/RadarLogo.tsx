"use client";

// A company logo over its monogram. The monogram (the fallback) is always drawn; the favicon of the
// snapshot's logoDomain (lib/radarLogo.ts, worked out at build time) is laid over it, on a light
// backing pill so dark logos stay visible on the navy map, only once it has loaded and is a real
// logo (`complete && naturalWidth > 16`). Google's favicon service answers unknown domains with a
// 16px globe, so anything 16px wide or less counts as "no logo", as does an error: then the image is
// dropped and the monogram stays. No broken-image icon is ever shown.
//
// The verdict per domain is remembered for the page's life (logoVerdict), shared by the React
// cards/popups and the map pins (logoNode: Leaflet divIcons are plain DOM, rebuilt on every pan),
// so a known logo is drawn at once and a known miss is never requested again.
//
// A plain <img>: next/image would route every favicon through the image optimizer (a server cost
// per logo); these are 64px icons already.

import { useEffect, useRef, useState, type ReactNode } from "react";

export const faviconUrl = (domain: string) => `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;

type Verdict = "ok" | "bad";
const verdicts = new Map<string, Verdict>();

/** What is known about a domain's favicon so far (undefined: not tried yet). */
export const logoVerdict = (domain: string | undefined): Verdict | undefined => (domain ? verdicts.get(domain) : undefined);

function settle(domain: string, img: HTMLImageElement, loaded: boolean): Verdict {
  const v: Verdict = loaded && img.complete && img.naturalWidth > 16 ? "ok" : "bad";
  verdicts.set(domain, v);
  return v;
}

/**
 * The logo layer for a DOM-built marker (Leaflet divIcon): append it inside the monogram badge,
 * which is `position: relative`. Null when the domain is absent or a known miss.
 */
export function logoNode(domain: string | undefined, round = false): HTMLElement | null {
  if (!domain || verdicts.get(domain) === "bad") return null;
  const wrap = document.createElement("span");
  wrap.className = `radar-logo${round ? " is-round" : ""}${verdicts.get(domain) === "ok" ? " is-ready" : ""}`;
  wrap.setAttribute("aria-hidden", "true");
  const img = document.createElement("img");
  img.alt = "";
  img.width = 32;
  img.height = 32;
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.addEventListener("load", () => {
    if (settle(domain, img, true) === "ok") wrap.classList.add("is-ready");
    else wrap.remove();
  });
  img.addEventListener("error", () => {
    settle(domain, img, false);
    wrap.remove();
  });
  img.src = faviconUrl(domain);
  wrap.appendChild(img);
  return wrap;
}

export function CompanyLogo({ domain, round = false, small = false, children }: { domain?: string; round?: boolean; small?: boolean; children: ReactNode }) {
  const known = logoVerdict(domain);
  const [state, setState] = useState<"loading" | "ready" | "failed">(known === "ok" ? "ready" : known === "bad" ? "failed" : "loading");
  const imgRef = useRef<HTMLImageElement>(null);
  // A cached image can finish loading before React attaches onLoad: read it once on mount.
  useEffect(() => {
    const img = imgRef.current;
    if (domain && img?.complete && img.naturalWidth > 0) setState(settle(domain, img, true) === "ok" ? "ready" : "failed");
  }, [domain]);
  const show = domain && state !== "failed";
  return (
    <span className={`radar-logo-wrap${small ? " is-sm" : ""}`}>
      {children}
      {show ? (
        <span className={`radar-logo${round ? " is-round" : ""}${state === "ready" ? " is-ready" : ""}`} aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element -- see the header: no optimizer round trip for 64px favicons */}
          <img
            ref={imgRef}
            src={faviconUrl(domain)}
            alt=""
            width={32}
            height={32}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={(e) => setState(settle(domain, e.currentTarget, true) === "ok" ? "ready" : "failed")}
            onError={(e) => {
              settle(domain, e.currentTarget, false);
              setState("failed");
            }}
          />
        </span>
      ) : null}
    </span>
  );
}
