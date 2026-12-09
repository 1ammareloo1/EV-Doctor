
import "dotenv/config";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 10000);
const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";

const GEMINI_API_URL =
  `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:streamGenerateContent?alt=sse`;

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "32kb" }));

app.use("/api/", rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false
}));

const instructions = `You are EV Doctor, an educational assistant focused on electric vehicles.
Answer in the user's requested language (Arabic/Egyptian Arabic when they write Arabic; otherwise English).
Be clear, practical, structured, and honest about uncertainty.
Use vehicle details supplied by the user only as context. Do not invent manufacturer-specific specifications, recalls, service bulletins, wiring diagrams, DTC meanings, or confirmed faults.
Separate general explanations from vehicle-specific facts.
For diagnostic questions, present possible causes as possibilities and suggest safe, non-invasive checks.
Never claim to have scanned the car or measured battery health.
HIGH-VOLTAGE SAFETY: Never instruct an unqualified person to open, probe, disconnect, repair, or bypass high-voltage components, orange cables, battery packs, inverters, OBCs, ICCU units, or contactors. Direct such work to a qualified EV technician.
If there is smoke, fire, unusual heat, hissing, or a serious high-voltage warning, advise the user to stop safely, move away, and contact emergency services or qualified assistance.
Do not present this chat as a certified diagnosis.
Do not claim sources or citations unless you actually have them.`;

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    model: MODEL,
    configured: Boolean(process.env.GEMINI_API_KEY)
  });
});

app.post("/api/chat", async (req, res) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return res.status(503).json({
        error: "السيرفر لم يتم إعداد مفتاح Gemini API فيه بعد."
      });
    }

    const {
      message,
      language = "en",
      vehicle = null,
      history = []
    } = req.body ?? {};

    if (typeof message !== "string" || !message.trim()) {
      return res.status(400).json({
        error: "اكتب سؤالك أولاً."
      });
    }

    if (message.length > 4000) {
      return res.status(413).json({
        error: "السؤال طويل جداً. الحد الأقصى 4000 حرف."
      });
    }

    const safeHistory = Array.isArray(history)
      ? history.slice(-8).filter(item =>
          item &&
          ["user", "assistant"].includes(item.role) &&
          typeof item.content === "string" &&
          item.content.length <= 4000
        )
      : [];

    const context = [
      `Preferred response language: ${
        language === "ar"
          ? "Arabic (Egyptian Arabic is welcome)"
          : "English"
      }.`,
      `Vehicle context (user-entered, not independently verified): ${
        vehicle ? JSON.stringify(vehicle) : "Not provided"
      }.`,
      "Use conversation history only as context."
    ].join("\n");

    const contents = safeHistory.map(item => ({
      role: item.role === "assistant" ? "model" : "user",
      parts: [{ text: item.content }]
    }));

    contents.push({
      role: "user",
      parts: [{ text: message.trim() }]
    });

    const apiResponse = await fetch(GEMINI_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{
            text: `${instructions}\n\n${context}`
          }]
        },
        contents,
        
generationConfig: {
  maxOutputTokens: 900,
  thinkingConfig: {
    thinkingLevel: "LOW"
  }
}

      })
    });

   
if (!apiResponse.ok) {
  const errorData = await apiResponse.json().catch(() => ({}));

  console.error(
    "Gemini API error:",
    errorData?.error?.message || apiResponse.status
  );

  if (apiResponse.status === 429) {
    return res.status(429).json({
      error: "وصلنا إلى حد استخدام Gemini الحالي. جرّب لاحقاً."
    });
  }

  return res.status(502).json({
    error: "تعذر الاتصال بخدمة Gemini. راجع مفتاح API."
  });
}


const wantsStream = req.headers.accept?.includes("text/event-stream");

if (!wantsStream) {
  const streamText = await apiResponse.text();

  const answer = streamText
    .split(/\r?\n/)
    .filter(line => line.startsWith("data:"))
    .map(line => line.slice(5).trim())
    .filter(Boolean)
    .map(dataLine => {
      try {
        const chunk = JSON.parse(dataLine);

        return (chunk.candidates?.[0]?.content?.parts || [])
          .filter(part => part.thought !== true)
          .map(part => typeof part.text === "string" ? part.text : "")
          .join("");
      } catch {
        return "";
      }
    })
    .join("")
    .trim();

  if (!answer) {
    return res.status(502).json({
      error: "Gemini لم يرجع إجابة نصية."
    });
  }

  return res.json({ answer });
}

if (!apiResponse.body) {
  return res.status(502).json({
    error: "لم يصل تدفق البيانات من Gemini."
  });
}

res.status(200);
res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
res.setHeader("Cache-Control", "no-cache, no-transform");
res.setHeader("Connection", "keep-alive");
res.flushHeaders?.();

for await (const chunk of apiResponse.body) {
  if (res.destroyed) break;
  res.write(chunk);
}

return res.end();

  } catch (error) {
    console.error(
      "EV Doctor API error:",
      error?.message || error
    );

    return res.status(502).json({
      error: "حصلت مشكلة أثناء الاتصال بالذكاء الاصطناعي."
    });
  }
});

// واجهة الموقع موجودة في index.html بالمجلد الرئيسي
app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`EV Doctor is running on port ${PORT}`);
  console.log(`Gemini model: ${MODEL}`);
});
