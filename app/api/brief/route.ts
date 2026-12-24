import { GoogleGenAI } from "@google/genai";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return Response.json({ error: "GEMINI_API_KEY is missing in .env.local" }, { status: 500 });
  const data = await req.json();
  const ai = new GoogleGenAI({ apiKey: key });
  const prompt = `You are a senior advisor to the Mayor of Karachi and the Sindh Local Government Department.
Write a one-page briefing from the flood simulation results below. Audience: the Mayor and KMC drainage officials, and it may be attached to a funding request to a development bank.

Rules:
- Start with a 2-sentence summary with the single most important number.
- Then "Fix first": the top 3 nala stretches with rupees saved, cleaning cost and rupees saved per rupee spent.
- Then "Build new" if there are new-drain suggestions, and "Too small" stretches that need widening.
- Then a short "Funding case" paragraph in plain development-bank language (benefit-cost ratio, people protected).
- Say clearly that figures are model estimates from public data (Copernicus ground heights, Overture buildings, OpenStreetMap nalas, EU JRC damage curves) and should be checked on site.
- Plain English, short bullets, no tables. Then repeat the summary and the "Fix first" list in Urdu script under the heading "اردو خلاصہ".
- Use Pakistani number words (lakh, crore).

DATA (JSON):
${JSON.stringify(data, null, 2)}`;
  try {
    const res = await ai.models.generateContent({ model: process.env.GEMINI_MODEL || "gemini-flash-latest", contents: prompt });
    return Response.json({ text: res.text ?? "" });
  } catch (e: any) {
    return Response.json({ error: e?.message ?? "Gemini request failed" }, { status: 502 });
  }
}
