import { GoogleGenAI, Type } from "@google/genai";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return Response.json({ error: "GEMINI_API_KEY is missing in .env.local" }, { status: 500 });
  const form = await req.formData();
  const file = form.get("photo");
  if (!(file instanceof File)) return Response.json({ error: "No photo uploaded" }, { status: 400 });
  const bytes = Buffer.from(await file.arrayBuffer()).toString("base64");
  const ai = new GoogleGenAI({ apiKey: key });
  try {
    const res = await ai.models.generateContent({
      model: process.env.GEMINI_MODEL || "gemini-flash-latest",
      contents: [{
        role: "user",
        parts: [
          { inlineData: { mimeType: file.type || "image/jpeg", data: bytes } },
          { text: "You inspect storm-water drains (nalas) in Karachi for the city. Look at this photo and judge how much of the channel's flow capacity is blocked by garbage, silt, plants or construction waste. If the photo does not show a drain, set is_drain to false. Be calibrated: a clear flowing channel is 0-15%, a channel half full of waste is about 50%, a channel you cannot see water in because of waste is 85-100%." },
        ],
      }],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            is_drain: { type: Type.BOOLEAN },
            blockage_percent: { type: Type.INTEGER },
            main_material: { type: Type.STRING, description: "e.g. plastic bags, silt, construction debris, plants" },
            confidence: { type: Type.STRING, enum: ["low", "medium", "high"] },
            reason_en: { type: Type.STRING, description: "One short sentence in English" },
            reason_ur: { type: Type.STRING, description: "The same sentence in Urdu script" },
          },
          required: ["is_drain", "blockage_percent", "main_material", "confidence", "reason_en", "reason_ur"],
        },
      },
    });
    const out = JSON.parse(res.text ?? "{}");
    out.blockage_percent = Math.max(0, Math.min(100, Number(out.blockage_percent) || 0));
    return Response.json(out);
  } catch (e: any) {
    return Response.json({ error: e?.message ?? "Gemini request failed" }, { status: 502 });
  }
}
