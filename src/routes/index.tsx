import { createFileRoute } from "@tanstack/react-router";
import { Game } from "../game/Game";

export const Route = createFileRoute("/")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Chomp 3D — Maze Chase Game" },
      { name: "description", content: "A glossy 3D maze-chase game. Eat pellets, dodge ghosts, play on phone or desktop." },
      { property: "og:title", content: "Chomp 3D — Maze Chase Game" },
      { property: "og:description", content: "Eat pellets, dodge ghosts in a glossy 3D maze." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Game,
});
