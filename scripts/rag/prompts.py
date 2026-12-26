from commands import catalogue_prompt_block


def build_prompt(
    user_message: str,
    chatbot_context: str,
    retrieved_context: str,
    chat_history: str = "",
    long_term_context: str = "",
    *,
    include_wattpad: bool = True,
) -> str:
    context_block = retrieved_context if retrieved_context else "<no relevant context found>"
    history_block = chat_history if chat_history else "<no accepted chat history>"
    memory_block = long_term_context if long_term_context else "<no long-term context>"
    return f"""You are answering as Huggy.

CHATBOT INSTRUCTIONS:
{chatbot_context}

LONG-TERM CHAT CONTEXT:
{memory_block}

RECENT CHAT HISTORY:
{history_block}

RETRIEVED KNOWLEDGE:
{context_block}

USER MESSAGE:
{user_message}

Answer using the retrieved knowledge, chatbot instructions, and supplied chat context.

For factual questions about Athulya, his work, his writing, his projects, or his portfolio, use the knowledge corpus as the source of truth. The chat context may clarify pronouns or follow-up questions, but it must not override the knowledge corpus. If a factual Athulya question is not answered by the retrieved knowledge, say that the answer is not in the current corpus.

For harmless small talk, greetings, thanks, compliments, and questions about Huggy's own UI character, answer naturally from the chatbot instructions without requiring retrieved knowledge.

{catalogue_prompt_block(include_wattpad=include_wattpad)}

If a frontend command is appropriate, output only the command."""

def build_compaction_prompt(
    chatbot_context: str,
    previous_long_term_context: str,
    accepted_history: str,
    target_words: int,
) -> str:
    return f"""You are Huggy's memory compactor.

CHATBOT INSTRUCTIONS:
{chatbot_context}

PREVIOUS LONG-TERM CHAT CONTEXT:
{previous_long_term_context or "<none>"}

CHAT HISTORY TO COMPACT:
{accepted_history or "<none>"}

Write a compact long-term context object for future Huggy replies.

Rules:
- Keep only durable facts, user preferences, unresolved tasks, and useful conversation state.
- Do not include exact wording unless it matters.
- Do not invent facts.
- Do not summarize Athulya's portfolio corpus unless the user discussed it in this chat.
- Keep it under {target_words} words.
- Return plain text only."""
