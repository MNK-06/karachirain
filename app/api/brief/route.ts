import { ask, failed } from "@/lib/ai";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const data = await req.json();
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
  try { return Response.json({ text: await ask({ prompt }) }); } catch (e) { return failed(e); }
}
