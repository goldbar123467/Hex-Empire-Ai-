require('dotenv').config();
const http = require('http')
const express = require('express');
const app = express();
const server = http.createServer(app)
const static = require('serve-static');

// Settings
app.set('port', process.env.PORT || 3000);
app.set('views', __dirname + '/views');
app.set('view engine', 'ejs');
app.use(static(__dirname + '/public'));
app.use(express.json());

var homepage = function(req, res) {
  res.render('index', {});
}

app.get('/', homepage);

// OpenRouter LLM proxy endpoint
app.post('/api/llm-move', async function(req, res) {
  const { model, messages, apiKey, max_tokens } = req.body;
  const key = apiKey || process.env.OPENROUTER_API_KEY;

  if (!key) {
    return res.status(400).json({ error: 'No API key provided. Set OPENROUTER_API_KEY or pass apiKey in request.' });
  }
  if (!model || typeof model !== 'string' || model.trim() === '') {
    return res.status(400).json({ error: 'model must be a non-empty string.' });
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages must be a non-empty array.' });
  }
  if (max_tokens !== undefined && (typeof max_tokens !== 'number' || max_tokens <= 0 || max_tokens > 2000)) {
    return res.status(400).json({ error: 'max_tokens must be a positive number no greater than 2000.' });
  }

  const maxRetries = 3;
  let lastError = null;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30000);

      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${key}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://github.com/samuelyuan/HexEmpireAI',
          'X-Title': 'Hex Empire LLM Battle Arena'
        },
        body: JSON.stringify({
          model: model,
          messages: messages,
          max_tokens: max_tokens || 400
        }),
        signal: controller.signal
      });

      clearTimeout(timeout);

      if (response.status === 429) {
        const backoff = Math.pow(2, attempt) * 1000;
        lastError = 'Rate limited (429)';
        await new Promise(r => setTimeout(r, backoff));
        continue;
      }

      if (!response.ok) {
        const errorText = await response.text();
        lastError = `OpenRouter API error ${response.status}: ${errorText}`;
        if (attempt < maxRetries - 1) {
          await new Promise(r => setTimeout(r, 1000));
          continue;
        }
        return res.status(response.status).json({ error: lastError });
      }

      const data = await response.json();
      const content = data.choices?.[0]?.message?.content || '';
      const usage = data.usage || {};

      return res.json({ content, usage });
    } catch (err) {
      lastError = err.name === 'AbortError' ? 'Request timed out (30s)' : err.message;
      if (attempt < maxRetries - 1) {
        await new Promise(r => setTimeout(r, Math.pow(2, attempt) * 1000));
        continue;
      }
    }
  }

  return res.status(500).json({ error: `Failed after ${maxRetries} attempts: ${lastError}` });
});

server.listen(app.get('port'), function(){
    console.log('HexEmpireAI is listening on port ' + app.get('port'));
});
