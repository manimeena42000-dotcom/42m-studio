const GEMINI_TEXT_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  let body;
  try { body = JSON.parse(event.body); } catch { return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON" }) }; }

  try {
    if (["analyze", "chat", "hair", "looks"].includes(body.action)) {
      return { statusCode: 200, body: JSON.stringify(await callGeminiText(body)) };
    }
    if (body.action === "image") {
      return { statusCode: 200, body: JSON.stringify(await callGeminiImage({ prompt: body.prompt, images: body.personImage ? [body.personImage] : [] })) };
    }
    if (body.action === "custom_look") {
      let textInfo = { title: "Custom Look", summary: body.description || "", fit_tips: ["Clean fit rakho"], hair: "Classic" };
      try { textInfo = await callGeminiText(body); } catch (e) {}
      const images = [];
      if (body.personImage) images.push(body.personImage);
      if (body.garmentImage) images.push(body.garmentImage);
      const prompt = `Preserve exact face and identity. Wear this outfit: ${body.description}. Studio editorial photo.`;
      try {
        const imgRes = await callGeminiImage({ prompt, images });
        return { statusCode: 200, body: JSON.stringify({ ...textInfo, image: imgRes.image }) };
      } catch (e) {
        return { statusCode: 200, body: JSON.stringify({ ...textInfo, image: null, image_error: e.message }) };
      }
    }
    if (body.action === "budget_style") {
      const budget = Math.max(100, Number(body.budget) || 1000);
      const occasion = body.occasion || "College / Casual";
      const requestType = body.requestType || "complete";
      const singleItem = body.singleItem || "T-Shirt";
      const profile = body.profile || "";
      const hasLiveApi = !!(process.env.SHOPPING_API_KEY || process.env.RAPIDAPI_KEY);

      const prompt = requestType === "single"
        ? `Suggest 1 best ${singleItem} for ${occasion} within ₹${budget}. Return ONLY JSON {"looks":[{"title":"Best ${singleItem}","style":"Single","items":[{"category":"${singleItem}","query":"${singleItem} men india cheapest","target_price":${budget}}]}]}`
        : `Suggest 3 complete outfits (Casual, Smart Casual, Trendy) for ${occasion}, total ≤ ₹${budget}. Each look: topwear + bottomwear + footwear. Return ONLY JSON {"looks":[{"title":"Casual Look","style":"Casual","items":[{"category":"T-Shirt","query":"mens tshirt cheapest","target_price":${Math.round(budget*0.25)}},{"category":"Jeans","query":"mens jeans cheapest","target_price":${Math.round(budget*0.45)}},{"category":"Shoes","query":"mens shoes cheapest","target_price":${Math.round(budget*0.28)}}]}]}`;

      let aiPlan = null;
      try {
        const d = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TEXT_MODEL}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }] })
        });
        const data = await d.json();
        const txt = data.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
        const m = txt.match(/\{[\s\S]*\}/);
        if (m) aiPlan = JSON.parse(m[0]);
      } catch (e) {}

      if (!aiPlan || !Array.isArray(aiPlan.looks)) aiPlan = { looks: getFallbackBudgetPlan(budget, occasion, requestType, singleItem) };

      const enrichedLooks = [];
      for (const look of aiPlan.looks) {
        let items = [], sum = 0;
        const rawItems = look.items || [];
        for (const it of rawItems) {
          const maxAllowed = Math.max(99, Math.min(it.target_price || Math.floor(budget / rawItems.length), budget - sum));
          const found = await searchRealProducts({ query: it.query || `${it.category} cheapest India`, maxPrice: maxAllowed, category: it.category, hasLiveApi });
          const best = found.find(p => (sum + p.price) <= budget);
          if (best) { items.push({ ...best, category: it.category }); sum += best.price; }
        }
        if (!items.length) continue;
        const shipping = items[0]?.shipping ?? null;
        const grandTotal = shipping ? sum + shipping : sum;
        enrichedLooks.push({ id: look.style?.toLowerCase().replace(/\W/g, "") || ("look" + enrichedLooks.length), title: look.title || (look.style + " Look"), style: look.style || "Casual", items, subtotal: sum, shipping, total: grandTotal, remaining: Math.max(0, budget - grandTotal), withinBudget: grandTotal <= budget });
      }
      return { statusCode: 200, body: JSON.stringify({ budget, occasion, requestType, api_connected: hasLiveApi, source: hasLiveApi ? "live_marketplace_api" : "curated_sandbox_catalog", disclosure: hasLiveApi ? "Live prices via shopping API. Sabse sasti available link show ki gayi hai." : "Live API configured nahi hai — Curated Sandbox Catalog use ho raha hai. Real prices ke liye SHOPPING_API_KEY add karein.", looks: enrichedLooks.slice(0, 3) }) };
    }
    return { statusCode: 400, body: JSON.stringify({ error: "Unknown action" }) };
  } catch (err) {
    return { statusCode: 500, body: JSON.stringify({ error: err.message || "Server error" }) };
  }
};

async function callGeminiText(body) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY missing");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TEXT_MODEL}:generateContent?key=${key}`;
  let contents = [];
  if (body.action === "analyze") {
    const img = String(body.image || "").replace(/^data:image\/\w+;base64,/, "");
    contents = [{ role: "user", parts: [{ text: "Analyze face. JSON: {face_shape, confidence, features:[], tips:[]}" }, { inline_data: { mime_type: "image/jpeg", data: img } }] }];
  } else if (body.action === "chat") {
    contents = (body.messages || []).map(m => ({ role: m.role === "user" ? "user" : "model", parts: [{ text: m.content }] }));
    if (body.profile) contents.unshift({ role: "user", parts: [{ text: `Profile: ${body.profile}` }] });
  } else if (body.action === "hair") {
    const face = body.face_shape || "Oval";
    const intent = body.intent || "hair";
    const text = intent === "beard"
      ? `Suggest 4 beard styles for ${face} face. JSON: {"styles":[{"name":"...","why":"...","barber_steps":["1","2","3","4"]}]}`
      : `Suggest 4 hairstyles for ${face} face. JSON: {"styles":[{"name":"...","length":"Short","sides_top":"...","upkeep":"...","why":"...","barber_steps":["1","2","3","4"]}]}`;
    contents = [{ role: "user", parts: [{ text }] }];
  } else if (body.action === "looks") {
    contents = [{ role: "user", parts: [{ text: `Occasion: ${body.occasion}, Budget ₹${body.budget}. JSON: {"looks":[{"title":"...","occasion":"...","pieces":[{"item":"...","colour":"..."}],"why":"...","budget_note":"...","hair":"..."}]}` }] }];
  } else if (body.action === "custom_look") {
    contents = [{ role: "user", parts: [{ text: `Outfit: ${body.description}. JSON: {title,summary,fit_tips:[],hair}` }] }];
  }
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contents }) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Gemini ${res.status}`);
  const text = data.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return { reply: text || "No reply" };
}

async function callGeminiImage({ prompt, images = [] }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY missing");
  const model = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
  const parts = [{ text: prompt }];
  for (const b64 of images) parts.push({ inline_data: { mime_type: "image/jpeg", data: String(b64).replace(/^data:image\/\w+;base64,/, "") } });
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } }) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Gemini image ${res.status}`);
  const outParts = data.candidates?.[0]?.content?.parts || [];
  const imgPart = outParts.find(p => p.inlineData || p.inline_data);
  if (!imgPart) throw new Error("Image unavailable (billing/access)");
  const mime = imgPart.inlineData?.mimeType || imgPart.inline_data?.mime_type || "image/png";
  const b64 = imgPart.inlineData?.data || imgPart.inline_data?.data;
  return { image: `data:${mime};base64,${b64}` };
}

async function searchRealProducts({ query, maxPrice, category, hasLiveApi }) {
  if (hasLiveApi && (process.env.RAPIDAPI_KEY || process.env.SHOPPING_API_KEY)) {
    try {
      const host = process.env.SHOPPING_API_HOST || "real-time-amazon-data.p.rapidapi.com";
      const key = process.env.RAPIDAPI_KEY || process.env.SHOPPING_API_KEY;
      const url = `https://${host}/search?query=${encodeURIComponent(query)}&country=IN&sort_by=PRICE_LOW_TO_HIGH`;
      const r = await fetch(url, { headers: { "x-rapidapi-key": key, "x-rapidapi-host": host } });
      const d = await r.json();
      const list = (d?.data?.products || []).map(p => ({
        id: p.asin || String(Math.random()).slice(2, 8),
        name: p.product_title || p.title,
        brand: p.brand || "Marketplace",
        price: Number(String(p.product_price || p.price || "0").replace(/[^\d.]/g, "")) || 0,
        oldPrice: Number(String(p.product_original_price || "0").replace(/[^\d.]/g, "")) || null,
        image: p.product_photo || p.image || "",
        sizes: ["S","M","L","XL"],
        available: p.is_best_seller !== false,
        shipping: null,
        buyUrl: p.product_url || p.url || `https://www.google.com/search?q=${encodeURIComponent(query + " buy online India")}`,
        affiliateUrl: p.product_url || p.url || "",
        source: "live_api"
      })).filter(p => p.price > 0 && p.price <= maxPrice).sort((a, b) => a.price - b.price);
      if (list.length) return list;
    } catch (e) {}
  }
  return getCuratedAlternatives(category, maxPrice, query);
}

function getCuratedAlternatives(category, maxPrice, queryHint) {
  const q = (queryHint || category || "").toLowerCase();
  const cat = q.includes("jean") || q.includes("pant") || q.includes("trouser") ? "bottomwear"
    : q.includes("shoe") || q.includes("sneaker") || q.includes("loafer") ? "footwear"
    : q.includes("kurta") ? "ethnic" : "topwear";
  const catalog = {
    topwear: [
      { name: "Cotton Crew Neck T-Shirt", brand: "ROADSTER", price: 249, img: "https://images.unsplash.com/photo-1521572163474-6864f9cf17ab?auto=format&fit=crop&w=500&q=80", buy: "https://www.myntra.com/tshirts" },
      { name: "Oversized Drop-Shoulder Tee", brand: "H&M", price: 499, img: "https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?auto=format&fit=crop&w=500&q=80", buy: "https://www.myntra.com/tshirts" },
      { name: "Linen Blend Casual Shirt", brand: "Snitch", price: 699, img: "https://images.unsplash.com/photo-1596755094514-f87e34085b2c?auto=format&fit=crop&w=500&q=80", buy: "https://www.myntra.com/shirts" }
    ],
    bottomwear: [
      { name: "Slim Fit Stretch Jeans", brand: "MUFTI", price: 449, img: "https://images.unsplash.com/photo-1542272604-787c3835535d?auto=format&fit=crop&w=500&q=80", buy: "https://www.myntra.com/jeans" },
      { name: "Relaxed Cargo Trousers", brand: "Bewakoof", price: 649, img: "https://images.unsplash.com/photo-1517445312882-bc9910d016b7?auto=format&fit=crop&w=500&q=80", buy: "https://www.ajio.com/cargo" }
    ],
    footwear: [
      { name: "White Casual Sneakers", brand: "RED TAPE", price: 299, img: "https://images.unsplash.com/photo-1525966222134-fcfa99b8ae77?auto=format&fit=crop&w=500&q=80", buy: "https://www.flipkart.com/sneakers" },
      { name: "Canvas Slip-Ons", brand: "Bata", price: 499, img: "https://images.unsplash.com/photo-1560769629-975ec94e6a86?auto=format&fit=crop&w=500&q=80", buy: "https://www.amazon.in/s?k=canvas+shoes" }
    ],
    ethnic: [{ name: "Cotton Kurta Pyjama Set", brand: "Manyavar", price: 799, img: "https://images.unsplash.com/photo-1583391733956-3750e0ff4e8b?auto=format&fit=crop&w=500&q=80", buy: "https://www.myntra.com/kurta" }]
  };
  return (catalog[cat] || catalog.topwear).filter(p => p.price <= maxPrice).sort((a, b) => a.price - b.price).map(p => ({
    id: "sbx_" + p.name.toLowerCase().replace(/\W/g, "").slice(0, 8), name: p.name, brand: p.brand, price: p.price, oldPrice: Math.round(p.price * 1.4), image: p.img, sizes: ["S","M","L","XL"], available: true, shipping: null, buyUrl: p.buy, affiliateUrl: p.buy + (p.buy.includes("?") ? "&" : "?") + "utm_source=42m_studio", source: "curated_sandbox", sandbox: true
  }));
}

function getFallbackBudgetPlan(budget, occasion, requestType, singleItem) {
  if (requestType === "single") return [{ title: `Best ${singleItem}`, style: "Single", items: [{ category: singleItem, query: `${singleItem} cheapest`, target_price: budget }] }];
  return [
    { title: "Casual Look", style: "Casual", items: [{ category: "T-Shirt", query: "cotton tshirt cheapest", target_price: Math.round(budget*0.25) }, { category: "Jeans", query: "slim jeans cheapest", target_price: Math.round(budget*0.45) }, { category: "Shoes", query: "white sneakers cheapest", target_price: Math.round(budget*0.28) }] },
    { title: "Smart Casual", style: "Smart Casual", items: [{ category: "Shirt", query: "linen shirt cheapest", target_price: Math.round(budget*0.32) }, { category: "Trousers", query: "chinos cheapest", target_price: Math.round(budget*0.40) }, { category: "Shoes", query: "loafers cheapest", target_price: Math.round(budget*0.25) }] },
    { title: "Trendy Look", style: "Trendy", items: [{ category: "T-Shirt", query: "oversized tshirt cheapest", target_price: Math.round(budget*0.28) }, { category: "Jeans", query: "cargo pants cheapest", target_price: Math.round(budget*0.42) }, { category: "Shoes", query: "chunky sneakers cheapest", target_price: Math.round(budget*0.26) }] }
  ];
}