import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { Game } from "./game/Game";
import { GameErrorBoundary } from "./components/GameErrorBoundary";
import { playables } from "./game/playables";

// Install best-effort health listeners early (Playables health reporting).
playables.installGlobalErrorListeners();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <GameErrorBoundary>
      <Game />
    </GameErrorBoundary>
  </StrictMode>,
);
