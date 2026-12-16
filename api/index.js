
const https = require("node:https");
const tls = require("node:tls");
const { randomUUID } = require("node:crypto");

let cachedToken = null;
let tokenExpiresAt = 0;
let cachedAgent = null;
let cachedCertificate = null;

function getHttpsAgent() {
  let certificate = process.env.GIGACHAT_CA_CERT;

  if (typeof certificate !== "string" || !certificate.trim()) {
    throw new Error("MISSING_GIGACHAT_CA_CERT");
  }

  certificate = certificate.replace(/\\n/g, "\n").trim();

  if (!certificate.includes("-----BEGIN CERTIFICATE-----")) {
    throw new Error("INVALID_GIGACHAT_CA_CERT");
  }

  if (!cachedAgent || cachedCertificate !== certificate) {
    cachedAgent = new https.Agent({
      ca: [...tls.rootCertificates, certificate]
    });
    cachedCertificate = certificate;
  }

  return cachedAgent;
}

function requestJson(url, options) {
  return new Promise((resolve, reject) => {
    const payload = options.body || "";
    const headers = { ...options.headers };

    if (payload) {
      headers["Content-Length"] = Buffer.byteLength(payload);
    }

    const request = https.request(
      url,
      {
        method: options.method || "GET",
        headers,
        agent: options.agent
      },
      (response) => {
        const chunks = [];

        response.on("data", (chunk) => {
          chunks.push(Buffer.from(chunk));
        });

        response.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let data = {};

          try {
            data = raw ? JSON.parse(raw) : {};
          } catch {
            reject(
              new Error(`NON_JSON_RESPONSE_HTTP_${response.statusCode}`)
            );
            return;
          }

          if (response.statusCode < 200 || response.statusCode >= 300) {
            const providerCode =
              typeof data.code === "string"
                ? data.code
                : typeof data.error === "string"
                  ? data.error
                  : "ERROR";

            const safeCode = providerCode
              .replace(/[^a-zA-Z0-9_-]/g, "_")
              .slice(0, 60);

            reject(
              new Error(`GIGACHAT_HTTP_${response.statusCode}_${safeCode}`)
            );
            return;
          }

          resolve(data);
        });
      }
    );

    request.setTimeout(18000, () => {
      const error = new Error("REQUEST_TIMEOUT");
      error.code = "ETIMEDOUT";
      request.destroy(error);
    });

    request.on("error", (error) => {
      reject(
        new Error(
          error.code ? `NETWORK_${error.code}` : "NETWORK_ERROR"
        )
      );
    });

    if (payload) request.write(payload);
    request.end();
  });
}

async function getAccessToken(agent) {
  if (cachedToken && Date.now() < tokenExpiresAt) {
    return cachedToken;
  }

  const authorizationKey = process.env.GIGACHAT_AUTH_KEY;

  if (!authorizationKey || !authorizationKey.trim()) {
    throw new Error("MISSING_GIGACHAT_AUTH_KEY");
  }

  const key = authorizationKey.trim();
  const authorization = key.startsWith("Basic ")
    ? key
    : `Basic ${key}`;

  const result = await requestJson(
    "https://ngw.devices.sberbank.ru:9443/api/v2/oauth",
    {
      method: "POST",
      agent,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Accept": "application/json",
        "RqUID": randomUUID(),
        "Authorization": authorization
      },
      body: "scope=GIGACHAT_API_PERS"
    }
  );

  if (!result.access_token) {
    throw new Error("GIGACHAT_TOKEN_NOT_RECEIVED");
  }

  cachedToken = result.access_token;
  tokenExpiresAt = Date.now() + 25 * 60 * 1000;

  return cachedToken;
}

async function askGigaChat(message) {
  const agent = getHttpsAgent();
  const token = await getAccessToken(agent);

  const model = process.env.GIGACHAT_MODEL || "GigaChat-3-Ultra";

  const result = await requestJson(
    "https://api.giga.chat/v1/chat/completions",
    {
      method: "POST",
      agent,
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content:
              "Ты голосовой помощник Яндекс Алисы. Отвечай на русском языке, естественно, понятно и по существу. Не используй Markdown-разметку, таблицы и длинные списки, так как ответ будет озвучен голосом."
          },
          {
            role: "user",
            content: message
          }
        ],
        stream: false,
        max_tokens: 400,
        temperature: 0.7
      })
    }
  );

  const answer = result.choices?.[0]?.message?.content;

  if (typeof answer !== "string" || !answer.trim()) {
    throw new Error("GIGACHAT_EMPTY_ANSWER");
  }

  return answer.trim().slice(0, 1024);
}

module.exports = async (req, res) => {
  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      service: "alice-personal-ai-v2",
      gigachatConfigured: Boolean(
        process.env.GIGACHAT_AUTH_KEY &&
        process.env.GIGACHAT_CA_CERT
      ),
      model: process.env.GIGACHAT_MODEL || "GigaChat-3-Ultra"
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  const body =
    typeof req.body === "string"
      ? JSON.parse(req.body || "{}")
      : req.body || {};

  const version = body.version || "1.0";
  const command =
    body.request?.command ||
    body.request?.original_utterance ||
    "";

  try {
    const answer = await askGigaChat(
      command.trim() || "Привет!"
    );

    return res.status(200).json({
      version,
      response: {
        text: answer,
        tts: answer,
        end_session: true
      }
    });
  } catch (error) {
    console.error(
      "[GigaChat] Request failed:",
      error?.message || "UNKNOWN_ERROR"
    );

    const fallback =
      "Сейчас не получилось связаться с моим ИИ-сервисом. Попробуй ещё раз немного позже.";

    return res.status(200).json({
      version,
      response: {
        text: fallback,
        tts: fallback,
        end_session: true
      }
    });
  }
};
