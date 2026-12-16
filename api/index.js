
module.exports = async (req, res) => {
  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      service: "alice-personal-ai-v2",
      message: "Webhook is working"
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  const body = req.body || {};
  const command = body.request?.command || "";

  const answer = command
    ? `Новая Алиса получила твой запрос: ${command}`
    : "Тестовый сервер работает!";

  return res.status(200).json({
    version: body.version || "1.0",
    response: {
      text: answer,
      tts: answer,
      end_session: true
    }
  });
};
