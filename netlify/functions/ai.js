// netlify/functions/ai.js
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-1.5-flash";

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  let body;
  try {
    body = JSON.parse(event.body);
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON" }) };
  }

  try {
    if (["analyze", "chat", "hair", "looks", "custom_look"].includes(body.action)) {
      const result = await callGemini(body);
      if (body.action === "custom_look") {
        try {
          const img = await callCloudflareImage(
            `Fashion outfit: ${body.description || "custom garment"}. Editorial studio photo.`
          );
          result.image = img.image;
        } catch (e) {
          console.error("Image generation failed:", e.message);
        }
      }
      return { statusCode: 200, body: JSON.stringify(result) };
    }

    if (body.action === "image") {
      const result = await callCloudflareImage(body.prompt);
      return { statusCode: 200, body: JSON.stringify(result) };
    }

    return { statusCode: 400, body: JSON.stringify({ error: "Unknown action" }) };
  } catch (err) {
    console.error(err);
    return { statusCode: 500, body: JSON.stringify({ error: err.message || "Server error" }) };
  }
};

async function callGemini(body) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY missing in Netlify environment variables");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${key}`;
  let contents = [];

  if (body.action === "analyze") {
    const imageBase64 = String(body.image || "").replace(/^data:image\/\w+;base64,/, "");
    contents = [
      {
        role: "user",
        parts: [
          {
            text: `Analyze this face photo and return ONLY valid JSON with keys: face_shape (string), confidence (string), features (array of strings), tips (array of strings).`
          },
          { inline_data: { mime_type: "image/jpeg", data: imageBase64 } }
        ]
      }
    ];
  } else if (body.action === "chat") {
    const messages = body.messages || [];
    contents = messages.map((m) => ({
      role: m.role === "user" ? "user" : "model",
      parts: [{ text: m.content }]
    }));
    if (body.profile) {
      contents.unshift({ role: "user", parts: [{ text: `User profile: ${body.profile}` }] });
    }
  } else if (body.action === "hair") {
    contents = [
      {
        role: "user",
        parts: [
          {
            text: `Generate 4 hairstyle suggestions for a person with face profile: ${body.profile || "unknown"}. Face shape: ${body.face_shape || "Oval"}. Return ONLY valid JSON with key "styles" (array). Each item must have: name, length, upkeep, why, barber_steps (array of strings).`
          }
        ]
      }
    ];
  } else if (body.action === "looks") {
    contents = [
      {
        role: "user",
        parts: [
          {
            text: `Generate 4 outfit looks for occasion: ${body.occasion}, budget: ₹${body.budget}. Profile: ${body.profile || "unknown"}. Return ONLY valid JSON with key "looks" (array). Each item: title, occasion, pieces (array of {item, colour}), why, budget_note, hair.`
          }
        ]
      }
    ];
  } else if (body.action === "custom_look") {
    contents = [
      {
        role: "user",
        parts: [
          {
            text: `Create styling summary for custom outfit: ${body.description}. Person image included: ${body.personImage ? "yes" : "no"}. Return ONLY valid JSON with keys: title, summary, fit_tips (array), hair.`
          }
        ]
      }
    ];
  }

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents })
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || `Gemini API error (${res.status})`);
  }

  const text = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      return JSON.parse(jsonMatch[0]);
    } catch {}
  }
  return { reply: text || "No reply from AI." };
}

async function callCloudflareImage(prompt) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) throw new Error("Cloudflare env vars missing");

  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`;

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ prompt })
  });

  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(data.errors?.[0]?.message || "Cloudflare AI error");
  }

  const result = data.result;
  if (result?.image) {
    return { image: `data:image/png;base64,${result.image}` };
  }
  if (Array.isArray(result) && result[0]?.image) {
    return { image: `data:image/png;base64,${result[0].image}` };
  }
  throw new Error("Unexpected Cloudflare response format");
}