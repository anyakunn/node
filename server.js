const http = require("node:http");

const port = Number(process.env.PORT || 8080);
const host = "0.0.0.0";
// server.js
import http from 'node:http';
import worker from './worker.js';
import dotenv from 'dotenv';

// Load environment variables from a .env file
dotenv.config();

// Map process.env to the Cloudflare Worker 'env' object
const env = {
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
  NVIDIA_API_KEY: process.env.NVIDIA_API_KEY,
  GROQ_API_KEY: process.env.GROQ_API_KEY,
  PROXY_ACCESS_TOKEN: process.env.PROXY_ACCESS_TOKEN,
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  DEFAULT_AGENT: process.env.DEFAULT_AGENT
};

const server = http.createServer(async (req, res) => {
  try {
    // 1. Construct the full URL
    const protocol = req.headers['x-forwarded-proto'] || 'http';
    const url = new URL(req.url, `${protocol}://${req.headers.host}`);

    // 2. Read the incoming body (if any)
    let body = undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const buffers = [];
      for await (const chunk of req) {
        buffers.push(chunk);
      }
      body = Buffer.concat(buffers);
    }

    // 3. Create a Web Standard Request
    const webRequest = new Request(url.toString(), {
      method: req.method,
      headers: req.headers,
      body: body
    });

    // 4. Call the Cloudflare Worker's fetch handler
    const webResponse = await worker.fetch(webRequest, env, {});

    // 5. Send the Web Standard Response back through Node's HTTP response
    res.statusCode = webResponse.status;
    
    // Copy headers
    webResponse.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    // Stream the response body (crucial for SSE / Streaming)
    if (webResponse.body) {
      const reader = webResponse.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
    }
    res.end();
    
  } catch (err) {
    console.error("Server Error:", err);
    res.statusCode = 500;
    res.end("Internal Server Error");
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 NexusAI Node.js Proxy running on http://localhost:${PORT}`);
  console.log(`Debug UI available at http://localhost:${PORT}/debug`);
});
