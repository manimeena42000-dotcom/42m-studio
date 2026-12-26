const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash";

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }
  let body;
  try { body = JSON.parse(event.body); }
  catch { return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON" }) }; }

  try {
    if (["analyze", "chat", "hair", "looks", "custom_look"].includes(body.action)) {
      let result = {};
      try {
        result = await callGemini(body);
      } catch (gemErr) {
        console.error("Gemini failed:", gemErr.message);
        if (body.action === "custom_look") {
          result = { title: "Custom Styled Look", summary: body.description || "Custom outfit", fit_tips: ["Clean fit rakho"], hair: "Classic Cut" };
        } else {
          throw gemErr;
        }
      }
      if (body.action === "custom_look") {
        try {
          const img = await callCloudflareImage(
            `Fashion outfit: ${body.description || "custom garment"}. Editorial studio photo.`
          );
          result.image = img.image;
        } catch (e) { console.error("CF img failed:", e.message); }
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
  if (!key) throw new Error("GEMINI_API_KEY missing");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${key}`;
  let contents = [];

  if (body.action === "analyze") {
    const imageBase64 = String(body.image || "").replace(/^data:image\/\w+;base64,/, "");
    contents = [{ role: "user", parts: [
      { text: "Analyze this face photo. Return ONLY JSON: {face_shape, confidence, features:[], tips:[]}" },
      { inline_data: { mime_type: "image/jpeg", data: imageBase64 } }
    ]}];
  } else if (body.action === "chat") {
    contents = (body.messages || []).map(m => ({
      role: m.role === "user" ? "user" : "model",
      parts: [{ text: m.content }]
    }));
  } else if (body.action === "hair") {
    contents = [{ role: "user", parts: [{ text:
      `Generate 4 hairstyles for profile: ${body.profile || "unknown"}, face: ${body.face_shape || "Oval"}. Return ONLY JSON {"styles":[{name,length,upkeep,why,barber_steps:[]}]}`
    }]}];
  } else if (body.action === "looks") {
    contents = [{ role: "user", parts: [{ text:
      `Generate 4 outfits for occasion: ${body.occasion}, budget ₹${body.budget}. Return ONLY JSON {"looks":[{title,occasion,pieces:[{item,colour}],why,budget_note,hair}]}`
    }]}];
  } else if (body.action === "custom_look") {
    contents = [{ role: "user", parts: [{ text:
      `Styling summary for: ${body.description}. Return ONLY JSON {title,summary,fit_tips:[],hair}`
    }]}];
  }

  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contents }) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Gemini error ${res.status}`);
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return { reply: text || "No reply" };
}

async function callCloudflareImage(prompt) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) throw new Error("Cloudflare env vars missing");
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt })
  });
  const data = await res.json();
  if (!res.ok || !data.success) throw new Error(data.errors?.[0]?.message || "CF error");
  const r = data.result;
  if (r?.image) return { image: `data:image/png;base64,${r.image}` };
  if (Array.isArray(r) && r[0]?.image) return { image: `data:image/png;base64,${r[0].image}` };
  throw new Error("Unexpected CF response");
}