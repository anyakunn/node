/**
 * NexusAI Worker Proxy
 * - Multi-provider support (OpenRouter + NVIDIA + Groq)
 * - Unified SSE Reasoning Stream normalizer (reasoning_content + <think> tags)
 * - Multi-Agent Council endpoint (/v1/council)
 * - Built-in Interactive Debug Prototype UI (/debug)
 */

const AGENT_REGISTRY = {
  "deepseek-r1": {
    id: "deepseek-r1",
    label: "DeepSeek R1 (Reasoner)",
    provider: "openrouter",
    primaryModel: "deepseek/deepseek-r1:free",
    fallbackModels: [
      "deepseek/deepseek-r1-0528:free",
      "qwen/qwq-32b:free",
      "google/gemini-2.0-flash-exp:free"
    ],
    supportsReasoning: true,
    temperature: 0.6,
    systemPrompt:
      "You are DeepSeek R1, a rigorous systems architect and analytical reasoning engine. Break problems down step-by-step inside your reasoning trace before delivering clean, production-ready answers."
  },
  "kimi-analyst": {
    id: "kimi-analyst",
    label: "Kimi K2 / Moonshot (Long-Context & Synthesis)",
    provider: "openrouter",
    primaryModel: "moonshotai/kimi-k2:free",
    fallbackModels: [
      "deepseek/deepseek-chat-v3-0324:free",
      "meta-llama/llama-3.3-70b-instruct:free",
      "google/gemini-2.0-flash-exp:free"
    ],
    supportsReasoning: true,
    temperature: 0.7,
    systemPrompt:
      "You are Kimi, a sharp research synthesizer and full-stack coding collaborator. Provide structured insights, edge-case checks, and concise actionable code."
  },
  "coding-master": {
    id: "coding-master",
    label: "Coding Master (Full-Stack & Reverse)",
    provider: "openrouter",
    primaryModel: "qwen/qwen-2.5-coder-32b-instruct:free",
    fallbackModels: [
      "deepseek/deepseek-chat-v3-0324:free",
      "deepseek/deepseek-r1:free",
      "meta-llama/llama-3.3-70b-instruct:free"
    ],
    supportsReasoning: true,
    temperature: 0.3,
    systemPrompt:
      "You are Coding Master. Deliver complete, runnable JavaScript/TypeScript/HTML/Worker implementations with zero placeholders, strict error handling, and clear architectural structure."
  },
  "auto-free": {
    id: "auto-free",
    label: "OpenRouter Auto (:free Router)",
    provider: "openrouter",
    primaryModel: "openrouter/free",
    fallbackModels: [
      "deepseek/deepseek-r1:free",
      "meta-llama/llama-3.3-70b-instruct:free",
      "google/gemini-2.0-flash-exp:free"
    ],
    supportsReasoning: true,
    temperature: 0.7,
    systemPrompt:
      "You are a helpful, direct AI assistant. Answer clearly and accurately."
  },
  "nvidia-llama3": {
    id: "nvidia-llama3",
    label: "NVIDIA Llama-3.1 70B",
    provider: "nvidia",
    primaryModel: "meta/llama-3.1-70b-instruct",
    fallbackModels: [
      "mistralai/mixtral-8x7b-instruct-v0.1",
      "meta/llama-3.1-8b-instruct"
    ],
    supportsReasoning: false,
    temperature: 0.7,
    systemPrompt:
      "You are a helpful AI assistant running on NVIDIA NIM. Answer clearly and accurately."
  },
  // --- NEW GROQ AGENT ---
  "groq-oss-120b": {
    id: "groq-oss-120b",
    label: "Groq (GPT-OSS 120B)",
    provider: "groq",
    primaryModel: "openai/gpt-oss-120b",
    fallbackModels: [
      "llama-3.3-70b-versatile",
      "mixtral-8x7b-32768"
    ],
    supportsReasoning: false,
    temperature: 0.7,
    systemPrompt:
      "You are a helpful AI assistant running on Groq. Answer clearly and accurately."
  }
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. Handle CORS Preflight for H5 / Iframe / Capacitor
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }), request, env);
    }

    // 2. Optional Proxy Token Guard (set PROXY_ACCESS_TOKEN in Worker secrets to lock down)
    if (env.PROXY_ACCESS_TOKEN && url.pathname.startsWith("/v1/")) {
      const authHeader = request.headers.get("Authorization") || "";
      const proxyHeader = request.headers.get("x-proxy-token") || "";
      const bearer = authHeader.replace(/^Bearer\s+/i, "").trim();

      if (bearer !== env.PROXY_ACCESS_TOKEN && proxyHeader !== env.PROXY_ACCESS_TOKEN) {
        return withCors(
          jsonResponse({ error: "Unauthorized: Invalid x-proxy-token or Bearer token" }, 401),
          request,
          env
        );
      }
    }

    try {
      // Route: Health Check
      if (url.pathname === "/health" && request.method === "GET") {
        return withCors(
          jsonResponse({
            status: "ok",
            timestamp: new Date().toISOString(),
            defaultAgent: env.DEFAULT_AGENT || "deepseek-r1",
            keysConfigured: {
              openrouter: Boolean(env.OPENROUTER_API_KEY),
              nvidia: Boolean(env.NVIDIA_API_KEY),
              groq: Boolean(env.GROQ_API_KEY),
              deepseekDirect: Boolean(env.DEEPSEEK_API_KEY),
              moonshotDirect: Boolean(env.MOONSHOT_API_KEY)
            }
          }),
          request,
          env
        );
      }

      // Route: List Available Agents & Free Models
      if (url.pathname === "/v1/models" && request.method === "GET") {
        const models = Object.values(AGENT_REGISTRY).map((agent) => ({
          id: agent.id,
          object: "model",
          label: agent.label,
          provider: agent.provider,
          primary_model: agent.primaryModel,
          fallbacks: agent.fallbackModels,
          supports_reasoning: agent.supportsReasoning
        }));

        return withCors(jsonResponse({ object: "list", data: models }), request, env);
      }

      // Route: Primary Chat Completions (Streaming + Non-Streaming)
      if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
        const response = await handleChatCompletions(request, env);
        return withCors(response, request, env);
      }

      // Route: Multi-Agent Council (DeepSeek + Kimi parallel execution)
      if (url.pathname === "/v1/council" && request.method === "POST") {
        const response = await handleCouncil(request, env);
        return withCors(response, request, env);
      }

      // Route: Debug Dry-Run Probe (JSON)
      if (url.pathname === "/debug/probe" && request.method === "GET") {
        const agentId = url.searchParams.get("agent") || env.DEFAULT_AGENT || "deepseek-r1";
        const resolved = resolveAgentConfig({ agent: agentId, think: true }, env);

        const endpoints = {
          openrouter: "https://openrouter.ai/api/v1/chat/completions",
          nvidia: "https://integrate.api.nvidia.com/v1/chat/completions",
          groq: "https://api.groq.com/openai/v1/chat/completions"
        };

        return withCors(
          jsonResponse({
            ok: true,
            resolvedAgent: resolved.agent.id,
            provider: resolved.provider,
            modelCascade: resolved.modelChain,
            upstreamUrl: endpoints[resolved.provider] || endpoints.openrouter,
            keysConfigured: {
              openrouter: Boolean(env.OPENROUTER_API_KEY),
              nvidia: Boolean(env.NVIDIA_API_KEY),
              groq: Boolean(env.GROQ_API_KEY)
            }
          }),
          request,
          env
        );
      }

      // Route: Built-in Interactive Debug Prototype Console (/debug or /)
      if ((url.pathname === "/debug" || url.pathname === "/") && request.method === "GET") {
        return withCors(
          new Response(renderDebugPrototypeHTML(url.origin), {
            headers: { "Content-Type": "text/html; charset=utf-8" }
          }),
          request,
          env
        );
      }

      return withCors(jsonResponse({ error: "Not Found", path: url.pathname }, 404), request, env);
    } catch (err) {
      return withCors(
        jsonResponse(
          {
            error: "Worker Execution Error",
            message: err instanceof Error ? err.message : String(err)
          },
          500
        ),
        request,
        env
      );
    }
  }
};

/**
 * Resolves agent preset, custom model overrides, system prompt injection, and fallback chain.
 */
function resolveAgentConfig(body, env) {
  const requestedAgentId = body.agent || env.DEFAULT_AGENT || "deepseek-r1";
  const agent = AGENT_REGISTRY[requestedAgentId] || AGENT_REGISTRY["deepseek-r1"];

  const provider = body.provider || agent.provider || "openrouter";

  const explicitModel =
    body.model && !AGENT_REGISTRY[body.model] ? body.model : agent.primaryModel;

  const modelChain = Array.from(
    new Set([explicitModel, ...agent.fallbackModels])
  );

  const userMessages = Array.isArray(body.messages) ? [...body.messages] : [];
  const hasSystem = userMessages.some((m) => m.role === "system");

  let systemContent = body.systemPrompt || agent.systemPrompt;
  if (body.webSearch) {
    systemContent +=
      "\n[Context Mode: Web-grounded synthesis requested. Cite assumptions clearly and structure key findings.]";
  }

  if (!hasSystem && systemContent) {
    userMessages.unshift({ role: "system", content: systemContent });
  }

  return {
    agent,
    provider,
    modelChain,
    messages: userMessages,
    stream: body.stream !== false,
    think: body.think !== false,
    temperature: typeof body.temperature === "number" ? body.temperature : agent.temperature
  };
}

/**
 * Handles /v1/chat/completions with automatic provider routing & reasoning stream normalization.
 */
async function handleChatCompletions(request, env) {
  const body = await request.json();
  const config = resolveAgentConfig(body, env);

  // Dynamically select API key based on provider
  let apiKey = body.apiKey;
  if (!apiKey) {
    if (config.provider === "nvidia") apiKey = env.NVIDIA_API_KEY;
    else if (config.provider === "groq") apiKey = env.GROQ_API_KEY;
    else apiKey = env.OPENROUTER_API_KEY;
  }

  if (!apiKey) {
    return jsonResponse(
      {
        error: `Missing API Key for provider: ${config.provider}`,
        hint: `Set ${config.provider.toUpperCase()}_API_KEY in Cloudflare Worker Secrets or pass apiKey in request JSON.`
      },
      400
    );
  }

  const originHeader = request.headers.get("Origin") || "https://nexus-ai.workers.dev";

  const { upstreamResponse, usedModel, attempts } = await fetchWithModelCascade({
    apiKey,
    provider: config.provider,
    modelChain: config.modelChain,
    messages: config.messages,
    stream: config.stream,
    think: config.think,
    temperature: config.temperature,
    originHeader
  });

  if (!upstreamResponse || !upstreamResponse.ok) {
    const errText = upstreamResponse ? await upstreamResponse.text() : "No response";
    return jsonResponse(
      {
        error: "All upstream models in cascade failed",
        status: upstreamResponse ? upstreamResponse.status : 500,
        attempts,
        detail: errText
      },
      upstreamResponse ? upstreamResponse.status : 500
    );
  }

  // Non-streaming JSON response
  if (!config.stream) {
    const data = await upstreamResponse.json();
    return jsonResponse({
      ...data,
      _workerMeta: {
        agent: config.agent.id,
        provider: config.provider,
        usedModel,
        attempts
      }
    });
  }

  // Streaming SSE response with unified reasoning parser
  const normalizedStream = createNormalizedSSEStream(upstreamResponse.body, {
    agentId: config.agent.id,
    provider: config.provider,
    usedModel
  });

  return new Response(normalizedStream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Used-Model": usedModel,
      "X-Agent-Id": config.agent.id
    }
  });
}

/**
 * Tries each model in modelChain until one succeeds across the specified provider.
 */
async function fetchWithModelCascade({
  apiKey,
  provider = "openrouter",
  modelChain,
  messages,
  stream,
  think,
  temperature,
  originHeader
}) {
  const attempts = [];
  let lastResponse = null;

  // Define Endpoint Routing & Header Builders
  const endpoints = {
    openrouter: {
      url: "https://openrouter.ai/api/v1/chat/completions",
      headers: (key) => ({
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "HTTP-Referer": originHeader,
        "X-Title": "NexusAI-Personal-Agent"
      })
    },
    nvidia: {
      url: "https://integrate.api.nvidia.com/v1/chat/completions",
      headers: (key) => ({
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      })
    },
    groq: {
      url: "https://api.groq.com/openai/v1/chat/completions",
      headers: (key) => ({
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      })
    }
  };

  const endpoint = endpoints[provider] || endpoints.openrouter;

  for (const model of modelChain) {
    const payload = {
      model,
      messages,
      stream,
      temperature
    };

    // Only send include_reasoning to OpenRouter to prevent other APIs from rejecting it
    if (provider === "openrouter") {
      payload.include_reasoning = think;
    }

    const res = await fetch(endpoint.url, {
      method: "POST",
      headers: endpoint.headers(apiKey),
      body: JSON.stringify(payload)
    });

    attempts.push({ provider, model, status: res.status });

    if (res.ok) {
      return { upstreamResponse: res, usedModel: model, attempts };
    }

    lastResponse = res;

    // Only cascade on rate-limit (429), unavailable (502/503/504), or model-not-found (404)
    if (![404, 429, 502, 503, 504].includes(res.status)) {
      break;
    }
  }

  return {
    upstreamResponse: lastResponse,
    usedModel: modelChain[modelChain.length - 1],
    attempts
  };
}

/**
 * Normalizes SSE chunks so both `delta.reasoning` / `delta.reasoning_content`
 * and inline `<think>...</think>` blocks emit cleanly as `delta.reasoning_content`.
 */
function createNormalizedSSEStream(readableBody, meta) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";
  let insideThinkTag = false;

  return new ReadableStream({
    async start(controller) {
      // Emit initial metadata event so the UI can display active model & agent badge immediately
      controller.enqueue(
        encoder.encode(`data: ${JSON.stringify({ type: "meta", ...meta })}\n\n`)
      );

      const reader = readableBody.getReader();

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith(":")) continue;

            if (line === "data: [DONE]") {
              controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              continue;
            }

            if (!line.startsWith("data: ")) continue;

            try {
              const json = JSON.parse(line.slice(6));
              const choice = json.choices?.[0];
              if (!choice) {
                controller.enqueue(encoder.encode(`${line}\n\n`));
                continue;
              }

              const delta = choice.delta || {};
              let reasoningChunk = delta.reasoning_content || delta.reasoning || "";
              let contentChunk = delta.content || "";

              // Extract inline <think>...</think> tags if model embeds reasoning inside content
              if (contentChunk.includes("<think>")) {
                insideThinkTag = true;
                contentChunk = contentChunk.replace("<think>", "");
              }
              if (insideThinkTag) {
                if (contentChunk.includes("</think>")) {
                  const [thinkPart, answerPart] = contentChunk.split("</think>");
                  reasoningChunk += thinkPart;
                  contentChunk = answerPart || "";
                  insideThinkTag = false;
                } else {
                  reasoningChunk += contentChunk;
                  contentChunk = "";
                }
              }

              const normalizedPayload = {
                ...json,
                choices: [
                  {
                    ...choice,
                    delta: {
                      ...delta,
                      reasoning_content: reasoningChunk || undefined,
                      content: contentChunk || undefined
                    }
                  }
                ]
              };

              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify(normalizedPayload)}\n\n`)
              );
            } catch {
              // Pass through unparsed lines safely
              controller.enqueue(encoder.encode(`${line}\n\n`));
            }
          }
        }
      } catch (err) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ error: err.message || "Stream interrupted" })}\n\n`
          )
        );
      } finally {
        controller.close();
      }
    }
  });
}

/**
 * Multi-Agent Council: Runs DeepSeek + Kimi concurrently and returns structured response.
 */
async function handleCouncil(request, env) {
  const body = await request.json();
  const apiKey = body.apiKey || env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return jsonResponse({ error: "Missing OPENROUTER_API_KEY for Council" }, 400);
  }

  const prompt = body.prompt || "";
  const originHeader = request.headers.get("Origin") || "https://b4.besokjer.workers.dev";

  const runAgent = async (agentId) => {
    const cfg = resolveAgentConfig(
      {
        agent: agentId,
        messages: [{ role: "user", content: prompt }],
        stream: false,
        think: true
      },
      env
    );

    const { upstreamResponse, usedModel } = await fetchWithModelCascade({
      apiKey,
      provider: cfg.provider,
      modelChain: cfg.modelChain,
      messages: cfg.messages,
      stream: false,
      think: true,
      temperature: cfg.temperature,
      originHeader
    });

    const data = await upstreamResponse.json();
    return {
      ok: upstreamResponse.ok,
      status: upstreamResponse.status,
      agent: agentId,
      model: usedModel,
      data: data.choices?.[0]?.message || data
    };
  };

  const [first, second] = await Promise.all([
    runAgent("deepseek-r1"),
    runAgent("kimi-analyst")
  ]);

  if (!first.ok || !second.ok) {
    return jsonResponse(
      {
        error: !first.ok ? "First agent call failed" : "Second agent call failed",
        first: first.data,
        second: second.data
      },
      !first.ok ? first.status : second.status
    );
  }

  return jsonResponse({
    status: "ok",
    first: first.data,
    second: second.data
  });
}

function withCors(response, request, env) {
  const origin = request.headers.get("Origin") || "*";
  const allowed = env.ALLOWED_ORIGINS || "*";
  const allowOrigin =
    allowed === "*" ? "*" : allowed.split(",").map((s) => s.trim()).includes(origin) ? origin : "null";

  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", allowOrigin);
  headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, x-proxy-token");
  headers.set("Access-Control-Expose-Headers", "X-Used-Model, X-Agent-Id");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}

/**
 * Built-in Debug Prototype HTML served on GET /debug
 */
function renderDebugPrototypeHTML(origin) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>NexusAI Worker — Debug Prototype</title>
<style>
body { background:#0b0c0e; color:#e5e7eb; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; padding:20px; max-width:860px; margin:0 auto; }
h1 { font-size:18px; color:#60a5fa; margin-bottom:4px; }
.sub { color:#9ca3af; font-size:12px; margin-bottom:16px; }
.row { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
select, input, textarea, button { background:#16181d; color:#f3f4f6; border:1px solid #2b2f3a; border-radius:8px; padding:10px; font-family:inherit; font-size:13px; }
input, select { flex:1; min-width:180px; }
textarea { width:100%; box-sizing:border-box; height:80px; margin-bottom:10px; }
button { background:#2563eb; border-color:#3b82f6; cursor:pointer; font-weight:600; }
button.sec { background:#1f2937; border-color:#374151; }
.box { background:#121316; border-left:2px solid #4b5563; padding:12px; border-radius:6px; margin-top:12px; white-space:pre-wrap; font-size:12px; max-height:220px; overflow-y:auto; }
.think { color:#9ca3af; border-left-color:#3b82f6; }
.out { color:#f9fafb; border-left-color:#10b981; }
</style>
</head>
<body>
<h1>NexusAI Worker Edge Proxy — Debug Prototype</h1>
<div class="sub">Endpoint: ${origin}/v1/chat/completions</div>
<div class="row">
<select id="agent">
<option value="deepseek-r1">Agent: DeepSeek R1 (:free)</option>
<option value="kimi-analyst">Agent: Kimi Analyst (:free)</option>
<option value="coding-master">Agent: Coding Master (:free)</option>
<option value="auto-free">Agent: OpenRouter Auto (:free)</option>
<option value="nvidia-llama3">Agent: NVIDIA Llama-3.1 70B</option>
<option value="groq-oss-120b">Agent: Groq (GPT-OSS 120B)</option>
</select>
<input id="apiKey" type="password" placeholder="Optional override sk-... (uses Worker Secret if blank)" />
</div>
<textarea id="prompt" placeholder="Enter prompt to test SSE thinking stream...">Design a rate-limiter in JavaScript and explain time complexity.</textarea>
<div class="row">
<button onclick="runStream()">Test SSE Stream</button>
<button class="sec" onclick="runProbe()">Probe Config (/debug/probe)</button>
<button class="sec" onclick="runHealth()">Check /health</button>
</div>
<div id="thinkBox" class="box think">Thinking trace will auto-scroll here...</div>
<div id="outBox" class="box out">Final response will stream here...</div>
<script>
async function runProbe() {
  const agent = document.getElementById('agent').value;
  const res = await fetch('/debug/probe?agent=' + encodeURIComponent(agent));
  document.getElementById('outBox').textContent = JSON.stringify(await res.json(), null, 2);
}
async function runHealth() {
  const res = await fetch('/health');
  document.getElementById('outBox').textContent = JSON.stringify(await res.json(), null, 2);
}
async function runStream() {
  const thinkBox = document.getElementById('thinkBox');
  const outBox = document.getElementById('outBox');
  thinkBox.textContent = '';
  outBox.textContent = '';

  const res = await fetch('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agent: document.getElementById('agent').value,
      apiKey: document.getElementById('apiKey').value.trim() || undefined,
      stream: true,
      think: true,
      messages: [{ role: 'user', content: document.getElementById('prompt').value }]
    })
  });

  if (!res.ok) {
    outBox.textContent = await res.text();
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parts = buf.split('\\n\\n');
    buf = parts.pop() || '';

    for (const p of parts) {
      if (!p.startsWith('data: ') || p === 'data: [DONE]') continue;
      const data = JSON.parse(p.slice(6));

      if (data.type === 'meta') {
        thinkBox.textContent += '[Provider: ' + data.provider + ' | Model: ' + data.usedModel + ']\\n';
        continue;
      }

      const delta = data.choices?.[0]?.delta || {};
      if (delta.reasoning_content) {
        thinkBox.textContent += delta.reasoning_content;
        thinkBox.scrollTop = thinkBox.scrollHeight;
      }
      if (delta.content) {
        outBox.textContent += delta.content;
        outBox.scrollTop = outBox.scrollHeight;
      }
    }
  }
}
</script>
</body>
</html>`;
}
