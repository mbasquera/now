"use client";

import { useState } from "react";

/** Compartilhar o evento (WhatsApp, Instagram…) pela folha nativa do celular; no computador, copia o link. */
export function ShareButton({ title, text }: { title: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        const url = window.location.href;
        if (navigator.share) {
          try {
            await navigator.share({ title, text, url });
          } catch {
            /* a pessoa fechou a folha de compartilhar */
          }
          return;
        }
        try {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 2500);
        } catch {
          window.prompt("Copie o link:", url);
        }
      }}
      className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl border border-line px-4 py-3 font-semibold text-white/90 hover:border-white/40"
    >
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
      </svg>
      {copied ? "Link copiado!" : "Compartilhar"}
    </button>
  );
}
