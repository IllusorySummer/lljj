import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";

async function readInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function normalizeMessages(messages) {
  return messages.map((message) => {
    if (typeof message.content === "string") return message;
    const content = message.content.map((part) => {
      if (part.type === "text") return part;
      if (part.type !== "image_url") throw new Error("Unsupported message content");
      const url = part.image_url?.url ?? "";
      const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(url);
      if (!match) throw new Error("AI images must use a base64 data URL");
      return {
        type: "image",
        image: Uint8Array.from(Buffer.from(match[2], "base64")),
        mediaType: match[1],
      };
    });
    return { role: message.role, content };
  });
}

try {
  const input = await readInput();
  const provider = createOpenAICompatible({
    name: "configured-ai",
    baseURL: input.baseURL,
    apiKey: input.apiKey,
  });
  const result = await generateText({
    model: provider.chatModel(input.model),
    messages: normalizeMessages(input.messages),
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(input.timeoutMs ?? 180_000),
  });
  process.stdout.write(result.text);
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
