import { generateText } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { env } from "@/lib/env";

const nim = createOpenAI({
  apiKey: env.NIM_API_KEY,
  baseURL: env.NIM_BASE_URL,
});

const fallback = "Have a few minutes? Pick one assignment in your planner and take a first step.";

export async function generateProductiveWindowNudge(): Promise<string> {
  try {
    const { text } = await generateText({
      model: nim.chat(env.NIM_MODEL),
      prompt: `Write one short study reminder for CourseCue. Suggest a small, practical first step for someone who has time to work on an assignment.

Use plain language. Keep it under 115 characters in a single line. Skip emojis, exclamation marks, slang, and hype. Don't guess what the student is working on or how they feel.

Example: Open your planner and spend ten minutes on the assignment you want to finish next.

Return only the reminder.`,
      abortSignal: AbortSignal.timeout(30_000),
    });
    const message = text.trim();
    if (!message || message.length > 115 || /[<>!\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u20E3]/u.test(message)) {
      return fallback;
    }
    return message;
  } catch (error) {
    console.error("Could not generate a focus reminder", error instanceof Error ? error.name : undefined);
    return fallback;
  }
}
