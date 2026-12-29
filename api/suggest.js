// Server-side AI card suggestions for the booster card game.
// The Gemini key lives ONLY in Vercel environment variables (GEMINI_API_KEY),
// never in the browser and never in logs or responses.

const MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
];

function cleanError(text, key) {
  let s = String(text == null ? '' : text);
  if (key) s = s.split(key).join('[redacted]');
  return s
    .replace(/AIza[0-9A-Za-z_-]+/g, '[redacted]')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[redacted]')
    .slice(0, 800);
}

function parseModelJson(text) {
  const t = String(text || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Gemini returned no JSON: ' + t.slice(0, 200));
  return JSON.parse(t.slice(start, end + 1));
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(503).json({ error: 'no_key' });

  let body = req.body || {};
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const word = String(body.word || '').trim();
  const previous = Array.isArray(body.previous)
    ? body.previous.map((x) => String(x).slice(0, 200)).slice(0, 12)
    : [];
  if (!word) return res.status(400).json({ error: 'bad_input' });

  const prompt = `إنت مساعد اقتراحات في لعبة تخمين عربية. الشيء السري على البطاقة هو «${word}».
اعطِ 6 اقتراحات مختلفة يقدر اللاعب يقولها أو يسألها بصوت عالٍ أثناء النقاش، بالعربي الفلسطيني البسيط والمرح.
كل اقتراح لازم يكون مرتبطًا فعلًا بالشيء السري وذكيًا ومفيدًا لكشف البوستر، لكن دون أن يكشف الشيء: ممنوع ذكر الكلمة السرية نفسها أو مرادفها المباشر أو اسمها الثاني، وممنوع وصف حاسم يجعل الجواب واضحًا فورًا. لمّح عن صفة أو استعمال أو مكان أو موقف من الحياة اليومية بتلميح غامض شوية.
نوّع بين سؤال للاعب الثاني وجملة يقولها اللاعب عن نفسه. كل اقتراح سطر واحد قصير جاهز للنطق كما هو.
${previous.length ? 'تجنّب تكرار هالاقتراحات السابقة أو ما يشبهها: ' + previous.join(' | ') : ''}
رد JSON فقط بدون أي نص ثاني: {"suggestions":["اقتراح 1","اقتراح 2","اقتراح 3","اقتراح 4","اقتراح 5","اقتراح 6"]}`;

  const failures = [];

  for (const model of MODELS) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.7, responseMimeType: 'application/json' },
          }),
        }
      );

      const raw = await r.text();
      if (!r.ok) {
        const error = cleanError(raw, key);
        console.error('Gemini request failed', { model, status: r.status, error });
        failures.push({ model, status: r.status, error });
        continue;
      }

      const data = JSON.parse(raw);
      const text = (data?.candidates?.[0]?.content?.parts || [])
        .map((part) => part?.text || '')
        .join('');
      const parsed = parseModelJson(text);
      const suggestions = (Array.isArray(parsed.suggestions) ? parsed.suggestions : [])
        .map((x) => String(x).trim())
        .filter((x) => x && !x.includes(word))
        .slice(0, 6);
      if (!suggestions.length) throw new Error('Gemini returned no usable suggestions');
      return res.status(200).json({ suggestions, model });
    } catch (e) {
      const error = cleanError(e && e.message ? e.message : e, key);
      console.error('Gemini request failed', { model, status: null, error });
      failures.push({ model, status: null, error });
    }
  }

  return res.status(502).json({ error: 'ai_failed', failures });
}
