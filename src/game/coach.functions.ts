import { createServerFn } from "@tanstack/react-start";

export const askCoach = createServerFn({ method: "POST" })
  .inputValidator((d: { question: string; board: string; difficulty: string; frightened: boolean }) => ({
    question: String(d.question).slice(0, 500),
    board: String(d.board).slice(0, 2000),
    difficulty: String(d.difficulty).slice(0, 10),
    frightened: Boolean(d.frightened),
  }))
  .handler(async ({ data }) => {
    const apiKey = process.env["LOVABLE_API_KEY"];
    if (!apiKey) return { tip: "", error: "The AI coach isn't set up yet." };
    const { createOpenAI } = await import("@ai-sdk/openai");
    const { streamText } = await import("ai");
    const provider = createOpenAI({
      baseURL: "https://ai.gateway.lovable.dev/v1",
      apiKey,
      headers: { "Lovable-API-Key": apiKey, "X-Lovable-AIG-SDK": "vercel-ai-sdk" },
    });
    let failure: unknown = null;
    try {
      const result = streamText({
        model: provider.responses("openai/gpt-6-astra"),
        system:
          "You are a quick coach for a maze-chase game. Map legend: # wall, . pellet, o power orb, P player, G ghost (lowercase g = frightened ghost, edible), space empty. Row 0 is the top. The left/right edges on the open middle rows wrap around. Give a concrete route in 2-4 short sentences using directions (up/down/left/right) and landmarks. No markdown.",
        prompt: `Difficulty: ${data.difficulty}. Ghosts frightened: ${data.frightened}.\nMap:\n${data.board}\n\nPlayer says: ${data.question || "What should I do now?"}`,
        maxRetries: 0,
        onError: ({ error }) => { failure = error; },
        providerOptions: {
          openai: { store: false, forceReasoning: true, reasoningEffort: "low", reasoningSummary: "auto", include: ["reasoning.encrypted_content"] },
        },
      });
      const tip = (await result.text).trim();
      if (failure || !tip) throw failure ?? new Error("empty");
      return { tip, error: null };
    } catch (e) {
      const status = (e as { statusCode?: number })?.statusCode;
      console.error("coach error", status, e);
      const msg = status === 429 ? "Coach is busy — try again in a moment." : status === 402 ? "AI credits have run out for this workspace." : "Coach couldn't answer right now.";
      return { tip: "", error: msg };
    }
  });
