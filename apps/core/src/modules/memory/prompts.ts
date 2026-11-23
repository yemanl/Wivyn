export const promptConstants: Record<string, string> = {
  recall:
    'Recall relevant memory nodes by cue, with optional node kinds or project scope. Returns supported recollections with their source and confidence. Say when nothing is recalled; do not invent memories.',
  sessionSearch:
    "Search past conversations for the owner's and your original messages containing every word of the query; tool output and inner thoughts are not searched. Returns titles, times and snippets, newest and best matches first.",
};
