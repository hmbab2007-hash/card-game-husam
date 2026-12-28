// Server-side AI evaluation for the booster card game.
// The Gemini key lives ONLY in Vercel environment variables (GEMINI_API_KEY),
// never in the browser and never in logs or responses.

const MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
];

// Remove anything that could be the API key before logging/returning an error.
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
  const { word, question } = body;
  if (!word || !question) return res.status(400).json({ error: 'bad_input' });

  const prompt = `إنت مشرف لعبة تخمين عربية. الشيء السري هو «${word}». سؤال اللاعب: «${question}».
قيّم قدّيش سؤال اللاعب قرّبه فعليًا من معرفة الشيء السري بالضبط، بفهم المعنى والعلاقة المنطقية، مش بمطابقة الحروف. كن صارمًا بالمعايرة: الصحيح وحده مش كفاية لدرجة عالية؛ الدرجة على قدّ ما السؤال يضيّق الاحتمالات ويقرّب من الهوية نفسها.

سلّم الدرجات (التزم فيه حرفيًا):
- great: واحد من هدول بس: (أ) مرادف أو شبه مرادف بالفصحى أو العامية الفلسطينية/الشامية، أو نفس الشيء باسم ثاني؛ أو (ب) القرين الملازم الذي لا يكاد ينفصل عن الشيء ويحدّد مجاله تحديدًا حاسمًا، مثل أداة وشريكتها الأساسية في الاستعمال. أمثلة معايرة: سري «صديق» وسؤال «هل هو رفيق؟» = great. سري «خيط» وسؤال «هل هو إبرة؟» = great، لأن الإبرة قرين الخيط الملازم في الخياطة.
- close: صفة أو علاقة مميِّزة وقريبة وخاصة نسبيًا بالشيء وتقرّب كثيرًا من هويته، لكنها ليست مرادفًا ولا قرينًا ملازمًا ولا تحسم الهوية. مثال معايرة: سري «صديق» وسؤال «هل هو موجود معي كل يوم؟» = close، لأن الحضور اليومي صفة قريبة ومميزة لكنها تنطبق على غيره أيضًا.
- ok: معلومة صحيحة لكن عامة جدًا أو فئة واسعة تنطبق على آلاف الأشياء، فلا تقرّب إلا شوية. مثال معايرة: سري «صديق» وسؤال «هل هو إنسان؟» = ok فقط، مش close ومش great، لأن «إنسان» فئة عامة. ونفس الحكم على فئات مثل حيوان/نبات/جماد/أداة/مكان/أكلة إذا كانت هي كل ما قاله السؤال.
- far: علاقة خاطئة أو بعيدة تمامًا أو ضدّ المعنى. مثال معايرة: سري «صديق» وسؤال «هل هو شجرة؟» = far.

قواعد إضافية:
- افهم العلاقات المنطقية كلها وقيّمها بنفس السلّم: نوع من، فئة أعم أو أخص، جزء من أو يحتوي على، صفة، وظيفة أو استعمال، مكان، سبب أو نتيجة، مادة يصنع منها، أو شيء يرتبط به. كل ما كانت العلاقة أخصّ وألزم وأكثر حسمًا ارتفعت الدرجة، وكل ما كانت أعمّ انخفضت.
- انتبه لاتجاه العلاقة وللنفي: قيّم صدق مضمون السؤال كما هو؛ عكس العلاقة أو نفي صفة صحيحة أبعد.
- الأسئلة الافتراضية للمقارنة مثل «لو كان حيوان شو بكون؟» أو «لو كان لون/أكلة/سيارة شو بكون؟» ليست ادعاءً أن الشيء حيوان أو لون أو أكلة، فلا تعاملها حرفيًا ولا تعطها far لهذا السبب. افهمها سؤالًا مجازيًا عن الطبع والصفات: قيّمها ok عادة لأنها تستكشف صفة عامة، وارفعها إلى close فقط إذا كانت المقارنة المذكورة في السؤال نفسه تصيب صفة مميزة جدًا بالشيء، ولا تعطها great أبدًا لمجرد المقارنة. وفي msg علّق على الطبع أو الصفة تلميحًا دون كشف الشيء.
- لا تكشف الشيء السري في msg أبدًا، ولا تكرر الكلمة السرية ولا مرادفها المباشر ولا قرينها الملازم، حتى لو كان السؤال نفسه ذكرها.
رد JSON فقط بدون أي نص ثاني: {"level":"great|close|ok|far","msg":"تعليق قصير محفّز بالعربي الفلسطيني، درجة واحدة"}`;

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
            generationConfig: { temperature: 0, responseMimeType: 'application/json' },
          }),
        }
      );

      const raw = await r.text();
      if (!r.ok) {
        const error = cleanError(raw, key);
        console.error('Gemini request failed', { model, status: r.status, error });
        failures.push({ model, status: r.status, error });
        continue; // try the next model
      }

      const data = JSON.parse(raw);
      const text = (data?.candidates?.[0]?.content?.parts || [])
        .map((part) => part?.text || '')
        .join('');
      const parsed = parseModelJson(text);
      if (!['great', 'close', 'ok', 'far'].includes(parsed.level)) {
        throw new Error('Gemini returned invalid level: ' + cleanError(text, key));
      }
      const level = parsed.level;
      const kind = level === 'great' ? 'great' : level === 'far' ? 'bad' : 'ok';
      const emoji = level === 'great' ? '🔥' : undefined;
      return res.status(200).json({
        kind,
        emoji,
        level,
        model,
        msg: String(parsed.msg || 'قربت شوية! كمّل 💪'),
      });
    } catch (e) {
      const error = cleanError(e && e.message ? e.message : e, key);
      console.error('Gemini request failed', { model, status: null, error });
      failures.push({ model, status: null, error });
      // try the next model
    }
  }

  // Sanitized upstream details only (status + error text, never the key),
  // so the real failure reason is visible in Vercel logs and to the caller.
  return res.status(502).json({ error: 'ai_failed', failures });
}
