// Server-side AI evaluation for the booster card game.
// The Gemini key lives ONLY in Vercel environment variables (GEMINI_API_KEY),
// never in the browser.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(503).json({ error: 'no_key' });
  const { word, question } = req.body || {};
  if (!word || !question) return res.status(400).json({ error: 'bad_input' });

  const prompt = `إنت مشرف لعبة تخمين عربية. الشيء السري هو «${word}». سؤال اللاعب: «${question}».
حلّل معنى السؤال وعلاقته الحقيقية بالشيء: مرادف أو قريب جدًا أو من نفس المجال = قوي جدًا، مرتبط جزئيًا = قريب، بالاتجاه الصح بس عام = قربت شوية، بعيد تمامًا = بعيد.
رد JSON فقط بدون أي نص ثاني: {"level":"great|close|ok|far","msg":"تعليق قصير محفّز بالعربي الفلسطيني، درجة واحدة، بدون كشف الشيء السري"}`;

  try {
    const r = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.4, responseMimeType: 'application/json' },
        }),
      }
    );
    if (!r.ok) return res.status(502).json({ error: 'ai_failed' });
    const data = await r.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(text);
    const level = ['great', 'close', 'ok', 'far'].includes(parsed.level) ? parsed.level : 'ok';
    const kind = level === 'great' ? 'great' : level === 'far' ? 'bad' : 'ok';
    const emoji = level === 'great' ? '🔥' : undefined;
    return res.status(200).json({ kind, emoji, msg: String(parsed.msg || 'قربت شوية! كمّل 💪') });
  } catch (e) {
    return res.status(502).json({ error: 'ai_failed' });
  }
}
