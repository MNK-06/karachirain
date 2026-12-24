// Server only. Claude reads the nala photos and writes the briefing.
import Anthropic from "@anthropic-ai/sdk";

type Ask = { prompt: string; image?: { type: string; data: string }; schema?: Record<string, unknown> };
export class AiError extends Error {}

export async function ask({ prompt, image, schema }: Ask): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey || apiKey.startsWith("paste-")) throw new AiError("Claude is not connected yet. Add ANTHROPIC_API_KEY to the .env.local file, then try again.");
  const client = new Anthropic({ apiKey, timeout: 90_000, maxRetries: 1 });
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (image) content.push({ type: "image", source: { type: "base64", media_type: image.type as "image/jpeg", data: image.data } });
  content.push({ type: "text", text: prompt });
  try {
    const res = await client.beta.messages.create({
      model: process.env.CLAUDE_MODEL || "claude-opus-5-6",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      output_config: { effort: schema ? "low" : "medium", ...(schema ? { format: { type: "json_schema" as const, schema } } : {}) },
      messages: [{ role: "user", content }],
    });
    if (res.stop_reason !== "end_turn") throw new AiError("Claude did not finish the answer. Try again.");
    return res.content.map(b => b.type === "text" ? b.text : "").join("");
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new AiError("Claude did not accept the API key. Check ANTHROPIC_API_KEY in .env.local.");
    if (e instanceof Anthropic.RateLimitError) throw new AiError("Claude is rate limited right now. Wait a moment and try again.");
    if (e instanceof Anthropic.APIConnectionError) throw new AiError("Could not reach Claude. Check the internet connection.");
    if (e instanceof Anthropic.APIError) throw new AiError(`Claude returned an error: ${e.message}`);
    throw e;
  }
}

export function failed(e: unknown) {
  if (!(e instanceof AiError)) console.error(e);
  return Response.json({ error: e instanceof AiError ? e.message : "The Claude request failed. Try again." }, { status: 502 });
}
