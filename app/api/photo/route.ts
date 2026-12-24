import { ask, failed } from "@/lib/ai";

export const runtime = "nodejs";

const PROMPT = "You inspect storm-water drains (nalas) in Karachi for the city. Look at this photo and judge how much of the channel's flow capacity is blocked by garbage, silt, plants or construction waste. If the photo does not show a drain, set is_drain to false. Be calibrated: a clear flowing channel is 0-15%, a channel half full of waste is about 50%, a channel you cannot see water in because of waste is 85-100%.";

const text = (description: string) => ({ type: "string", description });
const SCHEMA = {
  type: "object",
  properties: {
    is_drain: { type: "boolean" },
    blockage_percent: { type: "integer", description: "0 to 100" },
    main_material: text("e.g. plastic bags, silt, construction debris, plants"),
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    reason_en: text("One short sentence in English"),
    reason_ur: text("The same sentence in Urdu script"),
  },
  required: ["is_drain", "blockage_percent", "main_material", "confidence", "reason_en", "reason_ur"],
  additionalProperties: false,
};

export async function POST(req: Request) {
  const file = (await req.formData()).get("photo");
  if (!(file instanceof File)) return Response.json({ error: "No photo uploaded" }, { status: 400 });
  if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) return Response.json({ error: "Use a JPG, PNG or WebP photo." }, { status: 400 });
  try {
    const data = Buffer.from(await file.arrayBuffer()).toString("base64");
    const answer = await ask({ prompt: PROMPT, image: { type: file.type, data }, schema: SCHEMA });
    const out = JSON.parse(answer);
    out.blockage_percent = Math.max(0, Math.min(100, Number(out.blockage_percent) || 0));
    return Response.json(out);
  } catch (e) { return failed(e); }
}
