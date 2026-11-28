"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

// centro aproximado de cada capital (lat, lon), só para achar a mais próxima
const COORDS: Record<string, [number, number]> = {
  "rio-branco": [-9.97, -67.81], maceio: [-9.67, -35.74], macapa: [0.03, -51.07], manaus: [-3.12, -60.02],
  salvador: [-12.97, -38.5], fortaleza: [-3.73, -38.53], brasilia: [-15.79, -47.88], vitoria: [-20.32, -40.34],
  goiania: [-16.69, -49.26], "sao-luis": [-2.53, -44.3], cuiaba: [-15.6, -56.1], "campo-grande": [-20.47, -54.62],
  "belo-horizonte": [-19.92, -43.94], belem: [-1.46, -48.5], "joao-pessoa": [-7.12, -34.86], curitiba: [-25.43, -49.27],
  recife: [-8.05, -34.88], teresina: [-5.09, -42.8], "rio-de-janeiro": [-22.91, -43.17], natal: [-5.79, -35.21],
  "porto-alegre": [-30.03, -51.23], "porto-velho": [-8.76, -63.9], "boa-vista": [2.82, -60.67],
  florianopolis: [-27.6, -48.55], "sao-paulo": [-23.55, -46.63], aracaju: [-10.95, -37.07], palmas: [-10.18, -48.33],
};

function nearest(lat: number, lon: number) {
  let best = "sao-paulo";
  let bestD = Infinity;
  for (const [slug, [a, b]] of Object.entries(COORDS)) {
    const d = (a - lat) ** 2 + ((b - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (d < bestD) [best, bestD] = [slug, d];
  }
  return best;
}

/** Botão "Usar minha localização": abre a capital mais próxima de quem está no celular. */
export function NearestCity() {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  return (
    <div className="mt-4">
      <button
        type="button"
        disabled={state === "busy"}
        onClick={() => {
          if (!("geolocation" in navigator)) return setState("error");
          setState("busy");
          navigator.geolocation.getCurrentPosition(
            (p) => router.push(`/${nearest(p.coords.latitude, p.coords.longitude)}`),
            () => setState("error"),
            { maximumAge: 600_000, timeout: 10_000 },
          );
        }}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3.5 font-bold text-ink hover:brightness-110 disabled:opacity-70 sm:w-auto"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <circle cx="12" cy="12" r="3.5" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
          <circle cx="12" cy="12" r="7.5" />
        </svg>
        {state === "busy" ? "Procurando a capital mais perto…" : "Usar minha localização"}
      </button>
      {state === "error" && (
        <p className="mt-2 text-sm text-muted">
          Não deu para ver sua localização. Escolha a capital na lista abaixo.
        </p>
      )}
    </div>
  );
}

