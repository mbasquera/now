"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { getCity } from "@/lib/cities";

const ICONS = {
  city: (
    <>
      <path d="M3 21h18M5 21V8l6-4v17M11 21V4l8 4v13" />
      <path d="M8 10v.01M8 14v.01M8 18v.01M15 11v.01M15 15v.01" />
    </>
  ),
  live: (
    <>
      <circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" />
      <path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 4.9a10 10 0 0 0 0 14.2M19.1 4.9a10 10 0 0 1 0 14.2" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </>
  ),
  plus: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" />
      <path d="M12 8v8M8 12h8" />
    </>
  ),
};

function readCityCookie() {
  const m = document.cookie.match(/(?:^|; )now_city=([^;]+)/);
  return m && getCity(m[1]) ? m[1] : null;
}

/**
 * Barra de abas fixa no rodapé, só no celular (some a partir de 640px).
 * Leva para a cidade escolhida, para o que está rolando agora, para a troca de cidade e para divulgar evento.
 */
export function BottomNav() {
  const pathname = usePathname();
  const params = useSearchParams();
  const [saved, setSaved] = useState<string | null>(null);
  // o cookie é gravado pela página da cidade; relê a cada navegação
  useEffect(() => setSaved(readCityCookie()), [pathname]);

  const pathCity = getCity(pathname.split("/")[1] ?? "") ? pathname.split("/")[1] : null;
  const city = pathCity ?? saved;
  const onCity = !!pathCity;
  const isNow = onCity && params.get("dia") === "agora";

  const tabs = [
    {
      key: "city",
      label: city ? getCity(city)!.name : "Cidade",
      href: city ? `/${city}` : "/?trocar=1",
      icon: ICONS.city,
      active: onCity && !isNow,
    },
    {
      key: "live",
      label: "Agora",
      href: city ? `/${city}?dia=agora` : "/?trocar=1",
      icon: ICONS.live,
      active: isNow,
      live: true,
    },
    { key: "pin", label: "Trocar cidade", href: "/?trocar=1", icon: ICONS.pin, active: pathname === "/" },
    {
      key: "plus",
      label: "Divulgar",
      href: "/painel",
      icon: ICONS.plus,
      active: pathname.startsWith("/painel") || pathname.startsWith("/entrar") || pathname.startsWith("/admin"),
    },
  ];

  return (
    <nav
      aria-label="Navegação principal"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line/80 bg-bg/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden"
    >
      <ul className="grid grid-cols-4">
        {tabs.map((t) => (
          <li key={t.key}>
            <Link
              href={t.href}
              aria-current={t.active ? "page" : undefined}
              className={`flex h-16 flex-col items-center justify-center gap-1 px-1 text-[11px] font-semibold ${
                t.active ? "text-accent" : "text-muted active:text-white"
              }`}
            >
              <span className="relative">
                <svg
                  viewBox="0 0 24 24"
                  className="h-6 w-6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  {t.icon}
                </svg>
                {t.live && <span className="live-dot absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-live" />}
              </span>
              <span className="max-w-full truncate">{t.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
