import type { MetadataRoute } from "next";

/** Permite "Adicionar à tela inicial": o NOW abre em tela cheia, como um app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "NOW – esporte ao vivo na sua cidade",
    short_name: "NOW",
    description: "Jogos, lutas e campeonatos acontecendo agora ou hoje na sua cidade.",
    lang: "pt-BR",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#07111f",
    theme_color: "#07111f",
    icons: [
      { src: "/icon.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
    ],
  };
}
