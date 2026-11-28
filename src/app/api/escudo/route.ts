import { NextResponse, type NextRequest } from "next/server";

/** Só os servidores de escudos que as fontes usam (não é um proxy aberto). */
const HOSTS = new Set(["media.api-sports.io", "media-1.api-sports.io", "media-2.api-sports.io", "media-3.api-sports.io", "a.espncdn.com"]);

/**
 * Escudo de time servido pelo próprio site. O servidor de imagens da API-Sports recusa imagens pedidas direto
 * de outros sites (o celular mostrava um espaço vazio no lugar do escudo); aqui o pedido sai do servidor,
 * e a resposta fica guardada no cache da Vercel por uma semana.
 */
export async function GET(request: NextRequest) {
  const raw = request.nextUrl.searchParams.get("u") ?? "";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  if (url.protocol !== "https:" || !HOSTS.has(url.host)) return new NextResponse(null, { status: 400 });
  try {
    const res = await fetch(url, { headers: { accept: "image/*" }, signal: AbortSignal.timeout(8_000) });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.startsWith("image/")) return new NextResponse(null, { status: 404 });
    return new NextResponse(await res.arrayBuffer(), {
      headers: {
        "content-type": type,
        "cache-control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
      },
    });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}
