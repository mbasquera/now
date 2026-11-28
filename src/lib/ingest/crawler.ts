import type { SupabaseClient } from "@supabase/supabase-js";
import { getCity } from "../cities";
import { UNKNOWN_VENUE } from "../source";
import { checkSecretKey, getSupabaseAdmin } from "../supabase/admin";
import { cityFromVenueCity, normalize } from "./match-city";
import { parserFor } from "./parsers";
import { TBC_DURATION_MS, dayKey, zonedMidnight } from "../time";

/**
 * Leitor "educado" de sites públicos de eventos.
 *
 * - Respeita o robots.txt de cada site (se proibir, não lê) e o Crawl-delay; espera pelo menos 5 s entre
 *   duas páginas do mesmo site e lê no máximo PAGES_PER_SOURCE páginas por site em cada execução.
 * - Não relê a mesma página de evento por 24 h (tabela crawl_pages).
 * - Entende dados estruturados schema.org (JSON-LD do tipo Event/SportsEvent), que os sites publicam
 *   justamente para buscadores, e alguns sites oficiais com leitor próprio (parsers.ts). Fora isso, não adivinha nada.
 * - Jogo que já veio da API (mesmo esporte, cidade e horário) não é duplicado.
 * - Numa página que lista vários eventos (ex.: calendário da prefeitura), o evento é identificado pelo nome e pelo dia,
 *   não pelo horário: se a fonte muda o horário, o evento é atualizado em vez de aparecer duas vezes. E o que sumiu
 *   da página (mudou de dia, foi cancelado) é apagado na leitura seguinte.
 * - Evento sem cidade de capital, sem esporte reconhecível ou sem data é ignorado.
 * - Entra já APROVADO, com o link da página como fonte (o admin só modera divulgações de organizadores).
 *   Se o admin já tiver recusado um evento, a recusa é mantida.
 */

export const SITE_SOURCE = "site";
const USER_AGENT = "NOWBot/1.0 (agenda de esportes; +https://now-nine-ashy.vercel.app)";
const MIN_DELAY_MS = 5_000;
const PAGES_PER_SOURCE = 4;
const TIME_BUDGET_MS = 50_000; // a função da Vercel tem 60 s
const MAX_BYTES = 2_000_000;
const LOOKAHEAD_DAYS = 30;

type Robots = { disallow: string[]; allow: string[]; delayMs: number; blocked: boolean };
const robotsCache = new Map<string, Robots>();
const lastHit = new Map<string, number>();

async function robotsFor(origin: string): Promise<Robots> {
  const cached = robotsCache.get(origin);
  if (cached) return cached;
  let r: Robots = { disallow: [], allow: [], delayMs: MIN_DELAY_MS, blocked: false };
  try {
    const res = await fetch(`${origin}/robots.txt`, { headers: { "user-agent": USER_AGENT }, cache: "no-store" });
    if (res.status >= 500) r.blocked = true; // site com problema: melhor não insistir
    else if (res.ok) r = { ...parseRobots(await res.text()), blocked: false };
  } catch {
    r.blocked = true;
  }
  robotsCache.set(origin, r);
  return r;
}

/** Lê as regras do grupo "*" (ou "nowbot", se houver). */
export function parseRobots(txt: string): Omit<Robots, "blocked"> {
  const groups: { agents: string[]; disallow: string[]; allow: string[]; delay?: number }[] = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [, k, v] = m;
    const key = k.toLowerCase();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) groups.push((cur = { agents: [], disallow: [], allow: [] }));
      cur.agents.push(v.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === "disallow" && v) cur.disallow.push(v);
    if (key === "allow" && v) cur.allow.push(v);
    if (key === "crawl-delay" && !Number.isNaN(Number(v))) cur.delay = Number(v) * 1000;
  }
  const g = groups.find((x) => x.agents.includes("nowbot")) ?? groups.find((x) => x.agents.includes("*"));
  return {
    disallow: g?.disallow ?? [],
    allow: g?.allow ?? [],
    delayMs: Math.max(MIN_DELAY_MS, g?.delay ?? 0),
  };
}

function ruleMatches(rule: string, path: string) {
  const re = new RegExp(
    "^" + rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"),
  );
  return re.test(path);
}

export function allowedByRobots(r: Pick<Robots, "allow" | "disallow">, path: string) {
  const longest = (rules: string[]) => Math.max(-1, ...rules.filter((x) => ruleMatches(x, path)).map((x) => x.length));
  return longest(r.allow) >= longest(r.disallow);
}

class Skip extends Error {}

/** Busca uma página respeitando robots.txt e o intervalo mínimo por site. */
async function politeFetch(url: string, deadline: number): Promise<string> {
  const u = new URL(url);
  const robots = await robotsFor(u.origin);
  if (robots.blocked) throw new Skip("robots.txt indisponível; site pulado");
  if (!allowedByRobots(robots, u.pathname + u.search)) throw new Skip("proibido pelo robots.txt");
  const wait = (lastHit.get(u.host) ?? 0) + robots.delayMs - Date.now();
  if (Date.now() + Math.max(0, wait) > deadline) throw new Skip("sem tempo nesta execução");
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHit.set(u.host, Date.now());
  const res = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml" },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  return text.slice(0, MAX_BYTES);
}

// ---------- extração de schema.org ----------

type Json = Record<string, unknown>;
export type SiteEvent = {
  name: string;
  startDate: string;
  endDate?: string;
  url: string;
  venueName?: string;
  street?: string;
  locality?: string;
  isFree?: boolean;
  priceCents?: number | null;
  description?: string;
  sport?: string;
  externalId?: string;
};

function asArray<T>(v: T | T[] | undefined | null): T[] {
  return v == null ? [] : Array.isArray(v) ? v : [v];
}
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function isEvent(o: Json) {
  return asArray(o["@type"] as string | string[]).some((t) => typeof t === "string" && /Event$/.test(t));
}

function walk(node: unknown, out: Json[]) {
  for (const n of asArray(node)) {
    if (!n || typeof n !== "object") continue;
    const o = n as Json;
    if (isEvent(o)) out.push(o);
    walk(o["@graph"], out);
    for (const item of asArray(o["itemListElement"] as unknown[])) walk((item as Json)?.item ?? item, out);
  }
}

/** Eventos schema.org (JSON-LD) de uma página. */
export function extractEvents(html: string, pageUrl: string): SiteEvent[] {
  const found: Json[] = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    try {
      walk(JSON.parse(m[1].trim()), found);
    } catch {
      // JSON-LD quebrado: ignora esse bloco
    }
  }
  const events: SiteEvent[] = [];
  for (const e of found) {
    const name = str(e.name);
    const startDate = str(e.startDate);
    if (!name || !startDate) continue;
    const loc = asArray(e.location as Json | Json[]).find((l) => l && typeof l === "object") as Json | undefined;
    const addr = loc?.address;
    const address = (typeof addr === "object" && addr ? addr : {}) as Json;
    const offer = asArray(e.offers as Json | Json[])[0] as Json | undefined;
    const price = offer ? Number(offer.price ?? offer.lowPrice) : NaN;
    let url = str(e.url) ?? pageUrl;
    try {
      url = new URL(url, pageUrl).toString();
    } catch {
      url = pageUrl;
    }
    events.push({
      name,
      startDate,
      endDate: str(e.endDate),
      url,
      venueName: str(loc?.name),
      street: str(address.streetAddress) ?? (typeof addr === "string" ? addr : undefined),
      locality: str(address.addressLocality),
      isFree: e.isAccessibleForFree === true || e.isAccessibleForFree === "true" || price === 0,
      priceCents: Number.isFinite(price) && price > 0 ? Math.round(price * 100) : null,
      description: str(e.description)?.slice(0, 500),
    });
  }
  return events;
}

/** Links da página que contêm o trecho informado (mesmo site). */
export function extractLinks(html: string, pageUrl: string, pattern: string): string[] {
  const base = new URL(pageUrl);
  const out = new Set<string>();
  for (const m of html.matchAll(/href=["']([^"'#]+)["']/gi)) {
    try {
      const u = new URL(m[1], base);
      if (u.host === base.host && u.toString().includes(pattern) && u.toString() !== pageUrl) out.add(u.toString());
    } catch {
      // link inválido
    }
  }
  return [...out];
}

// ---------- classificação ----------

const SPORT_WORDS: [RegExp, string][] = [
  [/\b(jiu ?jitsu|bjj|jiu jitsu|grappling|no ?gi)\b/, "jiu-jitsu"],
  [/\b(mma|ufc|vale tudo|artes marciais mistas)\b/, "mma"],
  [/\bfutsal\b/, "futsal"],
  [/\b(basquete|basketball|nbb|3x3)\b/, "basquete"],
  [/\b(volei|volleyball|superliga)\b/, "volei"],
  [/\b(handebol|handball)\b/, "handebol"],
  [/\brugby\b/, "rugby"],
  [/\b(triathlon|triatlo|ironman|duathlon|duatlo|aquathlon|aquatlo)\b/, "triatlo"],
  [/\b(natacao|natação|travessia|aguas abertas|swim|swimming|maratona aquatica)\b/, "natacao"],
  [/\b(ciclismo|cycling|mtb|mountain bike|gran fondo|pedal|pedalada)\b/, "ciclismo"],
  [/\b(corrida|maratona|meia maratona|run|running|caminhada|trail|cross country)\b/, "corrida"],
  [/\b(futebol|football|soccer|campeonato brasileiro|copa do brasil)\b/, "futebol"],
];

export function detectSport(text: string): string | null {
  const n = normalize(text);
  for (const [re, slug] of SPORT_WORDS) if (re.test(n)) return slug;
  return null;
}

/** "2026-11-22T15:00" sem fuso é tratado como horário de Brasília. */
function parseDate(s: string): Date | null {
  const withTz = /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : /T\d/.test(s) ? `${s}-03:00` : `${s}T00:00:00-03:00`;
  const d = new Date(withTz);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---------- execução ----------

export type SiteResult = { url: string; pages: number; found: number; saved: number; note?: string };
export type CrawlSummary = { ok: boolean; message?: string; sites: SiteResult[] };

type Source = { id: number; url: string; link_pattern: string | null; sport_slug: string | null };

async function organizerFor(db: SupabaseClient, host: string): Promise<string> {
  const { data, error } = await db
    .from("organizers")
    .upsert({ source_key: `${SITE_SOURCE}:${host}`, name: host }, { onConflict: "source_key" })
    .select("id")
    .single();
  if (error) throw new Error(`organizador ${host}: ${error.message}`);
  return data!.id as string;
}

export function isEspnCalendar(url: string): boolean {
  const u = new URL(url);
  return /(^|\.)espn(deportes)?\.com(\.br)?$/.test(u.host) && /^\/futbol\/calendario\/?$/.test(u.pathname);
}

/** Data (AAAAMMDD) no horário de Brasília, "offset" dias depois de "now". */
function brDay(now: number, offset: number): string {
  return new Date(now + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }).replaceAll("-", "");
}

/**
 * Páginas de dia do calendário da ESPN (/futbol/calendario/_/fecha/AAAAMMDD): sempre hoje e amanhã, mais um rodízio
 * dos dias 2 a LOOKAHEAD_DAYS que muda a cada dia. Assim os 30 dias são cobertos em poucos dias sem pesar no site.
 */
export function espnDayPages(srcUrl: string, count: number, now = Date.now()): string[] {
  const origin = new URL(srcUrl).origin;
  const rest = Array.from({ length: LOOKAHEAD_DAYS - 1 }, (_, i) => i + 2);
  const extra = Math.max(0, count - 2);
  const start = extra ? (Math.floor(now / 86_400_000) * extra) % rest.length : 0;
  const picked = Array.from({ length: Math.min(extra, rest.length) }, (_, i) => rest[(start + i) % rest.length]);
  return [0, 1, ...picked].slice(0, count).map((d) => `${origin}/futbol/calendario/_/fecha/${brDay(now, d)}`);
}

async function crawlSource(
  db: SupabaseClient,
  src: Source,
  ids: { cities: Map<string, number>; sports: Map<string, number> },
  deadline: number,
  espnPages = PAGES_PER_SOURCE,
): Promise<SiteResult> {
  const result: SiteResult = { url: src.url, pages: 0, found: 0, saved: 0 };
  const events: SiteEvent[] = [];
  if (isEspnCalendar(src.url)) {
    // Calendário da ESPN: uma página por dia. Lê hoje, amanhã e um rodízio dos dias seguintes até 30 dias.
    for (const page of espnDayPages(src.url, espnPages)) {
      try {
        const html = await politeFetch(page, deadline);
        result.pages++;
        events.push(...(parserFor(page)?.(html, page) ?? []));
      } catch (e) {
        result.note = e instanceof Error ? e.message : String(e);
        if (e instanceof Skip) break;
      }
    }
    if (!result.pages) return result;
    result.note = undefined;
  } else
  try {
    const html = await politeFetch(src.url, deadline);
    result.pages++;
    events.push(...extractEvents(html, src.url), ...(parserFor(src.url)?.(html, src.url) ?? []));

    if (src.link_pattern) {
      const links = extractLinks(html, src.url, src.link_pattern);
      const since = new Date(Date.now() - 86_400_000).toISOString();
      const { data: seen } = await db.from("crawl_pages").select("url").in("url", links.slice(0, 200)).gt("fetched_at", since);
      const seenSet = new Set((seen ?? []).map((r) => r.url as string));
      for (const link of links.filter((l) => !seenSet.has(l)).slice(0, PAGES_PER_SOURCE - 1)) {
        try {
          const page = await politeFetch(link, deadline);
          result.pages++;
          events.push(...extractEvents(page, link), ...(parserFor(link)?.(page, link) ?? []));
          await db.from("crawl_pages").upsert({ url: link, fetched_at: new Date().toISOString() });
        } catch (e) {
          if (e instanceof Skip) {
            result.note = e.message;
            break;
          }
        }
      }
    }
  } catch (e) {
    result.note = e instanceof Error ? e.message : String(e);
    return result;
  }

  result.found = events.length;
  const now = Date.now();
  const limit = now + LOOKAHEAD_DAYS * 86_400_000;
  const host = new URL(src.url).host;
  const rows: Record<string, unknown>[] = [];
  let organizerId: string | null = null;

  for (const ev of events) {
    const citySlug = cityFromVenueCity(ev.locality);
    const sportSlug = ev.sport ?? detectSport(`${ev.name} ${ev.description ?? ""}`) ?? src.sport_slug;
    if (!citySlug || !sportSlug || !ids.cities.has(citySlug) || !ids.sports.has(sportSlug)) continue;
    const city = getCity(citySlug)!;
    // Só a data, sem horário: grava o dia inteiro (00:00–23:59 no fuso da cidade) e o site mostra "horário a confirmar".
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(ev.startDate.trim());
    const start = dateOnly ? new Date(zonedMidnight(ev.startDate.trim(), city.timezone)) : parseDate(ev.startDate);
    if (!start || start.getTime() > limit) continue;
    let end = !dateOnly && ev.endDate ? parseDate(ev.endDate) : null;
    if (dateOnly) end = new Date(start.getTime() + TBC_DURATION_MS);
    else if (!end || end <= start) end = new Date(start.getTime() + 3 * 3_600_000);
    if (end.getTime() < now) continue;
    organizerId ??= await organizerFor(db, host);
    rows.push({
      source: SITE_SOURCE,
      external_id:
        ev.externalId ?? (ev.url === src.url ? `${ev.url}#${normalize(ev.name)}|${dayKey(start, city.timezone)}` : ev.url),
      organizer_id: organizerId,
      city_id: ids.cities.get(citySlug)!,
      sport_id: ids.sports.get(sportSlug)!,
      title: ev.name.slice(0, 120),
      description: ev.description ?? null,
      venue_name: ev.venueName ?? UNKNOWN_VENUE,
      address: [ev.street, `${city.name} - ${city.uf}`].filter(Boolean).join(", "),
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      is_free: !!ev.isFree,
      price_cents: ev.isFree ? null : ev.priceCents ?? null,
      ticket_url: ev.url,
      source_url: ev.url,
    });
  }

  // Eventos lidos direto da página da lista: servem para apagar depois o que sumiu dela.
  const listed = isEspnCalendar(src.url)
    ? null
    : new Map(rows.filter((r) => r.source_url === src.url).map((r) => [r.external_id as string, r]));

  if (rows.length) {
    // Jogo que já existe por outra fonte (ex.: API) no mesmo esporte, cidade e horário (±45 min) não entra de novo.
    const times = rows.map((r) => new Date(r.starts_at as string).getTime());
    const { data: others } = await db
      .from("events")
      .select("sport_id, city_id, starts_at")
      .neq("source", SITE_SOURCE)
      .gte("starts_at", new Date(Math.min(...times) - 2_700_000).toISOString())
      .lte("starts_at", new Date(Math.max(...times) + 2_700_000).toISOString());
    const dup = (r: Record<string, unknown>) =>
      (others ?? []).some(
        (o) =>
          o.sport_id === r.sport_id &&
          o.city_id === r.city_id &&
          Math.abs(new Date(o.starts_at as string).getTime() - new Date(r.starts_at as string).getTime()) <= 2_700_000,
      );
    for (let i = rows.length - 1; i >= 0; i--) if (dup(rows[i])) rows.splice(i, 1);
  }

  if (rows.length) {
    // Não mexe no status de quem já existe (o admin pode ter aprovado ou recusado).
    const { data: existing } = await db
      .from("events")
      .select("external_id, status, rejection_reason")
      .eq("source", SITE_SOURCE)
      .in("external_id", rows.map((r) => r.external_id as string));
    const prev = new Map((existing ?? []).map((e) => [e.external_id as string, e]));
    const old = listed ? await listPageRows(db, src.url, now) : [];
    for (const r of rows) {
      const tz = getCity([...ids.cities].find(([, id]) => id === r.city_id)?.[0] ?? "")?.timezone ?? "America/Sao_Paulo";
      // mesmo evento gravado antes com outra identificação (ex.: horário antigo): mantém a recusa do admin
      const p =
        prev.get(r.external_id as string) ??
        old.find(
          (o) =>
            o.source_url === r.source_url &&
            normalize(o.title) === normalize(r.title as string) &&
            dayKey(new Date(o.starts_at), tz) === dayKey(new Date(r.starts_at as string), tz),
        );
      r.status = p?.status === "rejected" ? "rejected" : "approved";
      r.rejection_reason = p?.rejection_reason ?? null;
    }
    const unique = [...new Map(rows.map((r) => [r.external_id as string, r])).values()];
    const { error } = await db.from("events").upsert(unique, { onConflict: "source,external_id" });
    if (error) result.note = `Erro ao salvar: ${error.message}`;
    else result.saved = unique.length;
  }
  if (listed?.size && !result.note) await pruneListPage(db, src.url, listed, now, limit);
  return result;
}

type ListRow = { id: string; external_id: string; source_url: string; title: string; starts_at: string; status: string; rejection_reason: string | null };

/** Eventos ainda por acontecer que vieram desta página de lista. */
async function listPageRows(db: SupabaseClient, pageUrl: string, now: number): Promise<ListRow[]> {
  const { data } = await db
    .from("events")
    .select("id, external_id, source_url, title, starts_at, status, rejection_reason")
    .eq("source", SITE_SOURCE)
    .eq("source_url", pageUrl)
    .gt("ends_at", new Date(now).toISOString());
  return (data ?? []) as ListRow[];
}

/**
 * Apaga os eventos futuros (até o limite de leitura) que vieram desta página e não estão mais nela: horário ou dia
 * mudado na fonte (o antigo ficaria repetido), evento cancelado ou retirado do calendário.
 */
async function pruneListPage(db: SupabaseClient, pageUrl: string, listed: Map<string, unknown>, now: number, limit: number) {
  const stale = (await listPageRows(db, pageUrl, now))
    .filter((o) => !listed.has(o.external_id) && new Date(o.starts_at).getTime() <= limit)
    .map((o) => o.id);
  // Sumiu mais da metade da lista de uma vez? Melhor desconfiar de mudança no formato do site e não apagar nada.
  if (stale.length > Math.max(10, listed.size)) return;
  if (stale.length) await db.from("events").delete().in("id", stale);
}

/** Lê os sites cadastrados em crawl_sources e grava os eventos encontrados como pendentes. */
/**
 * "all": todos os sites (botão do /admin). "sites": todos menos o calendário da ESPN (cron diário).
 * "futebol": só o calendário da ESPN, com mais páginas (cron próprio, para cobrir 30 dias de jogos).
 */
export type CrawlScope = "all" | "sites" | "futebol";
const ESPN_PAGES_FUTEBOL = 8;

export async function runCrawl(trigger: "cron" | "admin", scope: CrawlScope = "all"): Promise<CrawlSummary> {
  const db = getSupabaseAdmin();
  if (!db) return { ok: false, message: "Falta SUPABASE_SECRET_KEY nas variáveis de ambiente.", sites: [] };
  const keyProblem = checkSecretKey();
  if (keyProblem) return { ok: false, message: keyProblem, sites: [] };

  const deadline = Date.now() + TIME_BUDGET_MS;
  const { data: sources, error } = await db
    .from("crawl_sources")
    .select("id, url, link_pattern, sport_slug")
    .eq("enabled", true)
    .order("last_run_at", { ascending: true, nullsFirst: true });
  if (error)
    return { ok: false, message: `Rode supabase/migrations/0008_sites.sql no Supabase (${error.message}).`, sites: [] };

  const [{ data: cities }, { data: sports }] = await Promise.all([
    db.from("cities").select("id, slug"),
    db.from("sports").select("id, slug"),
  ]);
  const ids = {
    cities: new Map((cities ?? []).map((c) => [c.slug as string, c.id as number])),
    sports: new Map((sports ?? []).map((s) => [s.slug as string, s.id as number])),
  };

  const { data: run } = await db.from("import_runs").insert({ trigger: scope === "futebol" ? `futebol-${trigger}` : `sites-${trigger}` }).select("id").single();
  const sites: SiteResult[] = [];
  const chosen = ((sources ?? []) as Source[]).filter((src) =>
    scope === "all" ? true : scope === "futebol" ? isEspnCalendar(src.url) : !isEspnCalendar(src.url),
  );
  for (const src of chosen) {
    if (Date.now() > deadline) {
      sites.push({ url: src.url, pages: 0, found: 0, saved: 0, note: "sem tempo nesta execução; fica para a próxima" });
      continue;
    }
    const r = await crawlSource(db, src, ids, deadline, scope === "futebol" ? ESPN_PAGES_FUTEBOL : PAGES_PER_SOURCE);
    sites.push(r);
    await db
      .from("crawl_sources")
      .update({
        last_run_at: new Date().toISOString(),
        last_result: r.note ?? `${r.pages} página(s), ${r.found} evento(s) achado(s), ${r.saved} salvo(s)`,
      })
      .eq("id", src.id);
  }
  const summary: CrawlSummary = { ok: true, sites };
  if (run) await db.from("import_runs").update({ finished_at: new Date().toISOString(), ok: true, summary }).eq("id", run.id);
  return summary;
}
