// Heuristic, id-based filter that hides models that cannot run an agent chat turn.
// Display-only: the full list stays available behind the "Show all models" toggle.
const NON_CHAT_MODEL_PATTERN =
  /(^|[-_/.:])(image|images|dall-e|gpt-image|tts|transcribe|whisper|realtime|audio|embedding|embeddings|embed|moderation|search-api|live|healthcare)([-_/.:]|$)|text-embedding|omni-moderation/i;

export function isLikelyChatModel(modelId: string): boolean {
  return !NON_CHAT_MODEL_PATTERN.test(modelId);
}

/** Filters non-chat ids unless `showAll`; always keeps `keep` (the current value) and preserves API order. */
export function filterChatModels(models: string[], showAll: boolean, keep?: string): string[] {
  if (showAll) return models;
  return models.filter((id) => id === keep || isLikelyChatModel(id));
}
