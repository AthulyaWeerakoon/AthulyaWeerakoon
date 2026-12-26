"""Gradio entrypoint for the Huggy Hugging Face Space."""

from __future__ import annotations

import hmac
import os
import sys
from pathlib import Path

import gradio as gr


ROOT = Path(__file__).resolve().parent
RAG_DIR = ROOT / "scripts" / "rag"
if not RAG_DIR.exists():
    RAG_DIR = ROOT / "rag"
sys.path.insert(0, str(RAG_DIR))

from chat_gemini import DEFAULT_MODEL as DEFAULT_GEMINI_MODEL, HuggyGemini  # noqa: E402
from chat_groq import (  # noqa: E402
    DEFAULT_MAX_OUTPUT_TOKENS as DEFAULT_GROQ_MAX_OUTPUT_TOKENS,
    DEFAULT_MODEL as DEFAULT_GROQ_MODEL,
    HuggyGroq,
)
from commands import (  # noqa: E402
    classify_link_intent, informational_link_reply, load_catalogue, match_frontend_command,
    requires_article_clarification, sanitize_response_links, validate_frontend_command,
)
from conversation import (  # noqa: E402
    ContextBudgetError,
    DEFAULT_COMPACT_HISTORY_WORDS,
    DEFAULT_COMPACT_TARGET_WORDS,
    DEFAULT_MAX_HISTORY_WORDS,
    DEFAULT_MAX_LONG_TERM_WORDS,
    DEFAULT_MAX_MESSAGE_WORDS,
    budget_history_newest,
    budget_history_oldest,
    pair_dicts,
    refusal_for_long_message,
    validate_long_term_context,
    word_count,
)
from rate_limits import rate_limit_payload  # noqa: E402
from creative_policy import (  # noqa: E402
    SAFE_REPLY as CREATIVE_SAFE_REPLY,
    acknowledge,
    explicit_creative_intent,
    generic_creative_question,
    guard_reply,
)


_huggy: HuggyGemini | HuggyGroq | None = None


def env_int(name: str, default: int) -> int:
    value = os.environ.get(name)
    if value is None:
        return default
    try:
        return int(value)
    except ValueError:
        return default


def env_truthy(name: str) -> bool:
    return os.environ.get(name, "").lower() in {"1", "true", "yes", "on"}


MAX_MESSAGE_WORDS = env_int("HUGGY_MAX_MESSAGE_WORDS", DEFAULT_MAX_MESSAGE_WORDS)
MAX_HISTORY_WORDS = env_int("HUGGY_MAX_HISTORY_WORDS", DEFAULT_MAX_HISTORY_WORDS)
MAX_LONG_TERM_WORDS = env_int("HUGGY_MAX_LONG_TERM_WORDS", DEFAULT_MAX_LONG_TERM_WORDS)
COMPACT_HISTORY_WORDS = env_int("HUGGY_COMPACT_HISTORY_WORDS", DEFAULT_COMPACT_HISTORY_WORDS)
COMPACT_TARGET_WORDS = env_int("HUGGY_COMPACT_TARGET_WORDS", DEFAULT_COMPACT_TARGET_WORDS)
API_ONLY = env_truthy("HUGGY_API_ONLY")
REQUIRE_SECRET = env_truthy("HUGGY_REQUIRE_SECRET") or bool(os.environ.get("HUGGY_CLOUDFLARE_SECRET"))
SECRET_HEADER_NAME = os.environ.get("HUGGY_SECRET_HEADER", "x-huggy-secret").lower()
SECRET_VALUE = os.environ.get("HUGGY_CLOUDFLARE_SECRET", "")
PORTFOLIO_URL = os.environ.get("HUGGY_PORTFOLIO_URL", "https://athulyaweerakoon.xyz")


def get_huggy():
    global _huggy
    if _huggy is None:
        provider = os.environ.get("HUGGY_PROVIDER", "groq").lower()
        configured_output_cap = int(
            os.environ.get("HUGGY_MAX_OUTPUT_TOKENS", str(DEFAULT_GROQ_MAX_OUTPUT_TOKENS))
        )
        common_kwargs = {
            "artifact_dir": ROOT / "rag_artifacts",
            "chatbot_context_path": ROOT / "knowledge" / "huggy-chatbot-context.md",
            "local_files_only": env_truthy("RAG_LOCAL_FILES_ONLY"),
            "max_chunks": int(os.environ.get("HUGGY_MAX_CHUNKS", "6")),
            "score_threshold": float(os.environ.get("HUGGY_SCORE_THRESHOLD", "0.34")),
            "max_output_tokens": configured_output_cap if provider == "groq" else min(240, configured_output_cap),
        }
        if provider == "groq":
            _huggy = HuggyGroq(
                model=os.environ.get("GROQ_MODEL", DEFAULT_GROQ_MODEL),
                **common_kwargs,
            )
        else:
            _huggy = HuggyGemini(
                model=os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL),
                **common_kwargs,
            )
    return _huggy


def _error_response(message: str, *, refused: bool = True) -> dict:
    return {
        "reply": message,
        "backend_refused": refused,
        "accepted_history": [],
        "forwarded_history": [],
        "ignored_history": [],
        "metadata": {
            "accepted_history_words": 0,
            "forwarded_history_words": 0,
            "max_message_words": MAX_MESSAGE_WORDS,
            "max_history_words": MAX_HISTORY_WORDS,
            "max_long_term_words": MAX_LONG_TERM_WORDS,
        },
    }


def _request_header(request: gr.Request | None, name: str) -> str:
    if request is None:
        return ""
    headers = getattr(request, "headers", {}) or {}
    if hasattr(headers, "get"):
        return headers.get(name, "") or headers.get(name.lower(), "") or headers.get(name.title(), "")
    return ""


def _authorized(request: gr.Request | None) -> bool:
    if not REQUIRE_SECRET:
        return True
    if not SECRET_VALUE:
        return False
    return hmac.compare_digest(_request_header(request, SECRET_HEADER_NAME), SECRET_VALUE)


def _unauthorized_response() -> dict:
    return {
        "reply": "Unauthorized.",
        "backend_refused": True,
        "accepted_history": [],
        "forwarded_history": [],
        "ignored_history": [],
        "metadata": {"error": "missing_or_invalid_cloudflare_secret_header"},
    }


def _headers_from_exception(exc: Exception):
    response = getattr(exc, "response", None)
    if response is None:
        return None
    return getattr(response, "headers", None)


def _rate_limit_metadata(exc: Exception) -> dict:
    headers = _headers_from_exception(exc)

    status_code = getattr(exc, "status_code", None)
    if status_code is None:
        response = getattr(exc, "response", None)
        status_code = getattr(response, "status_code", None)

    metadata = rate_limit_payload(
        headers,
        provider=os.environ.get("HUGGY_PROVIDER", "groq").lower(),
        status_code=status_code,
    )
    is_rate_limited = status_code == 429 or bool(metadata.get("retry_after"))
    if not is_rate_limited:
        return {}

    return {
        "error": "rate_limited",
        **metadata,
    }


def _rate_limit_response(exc: Exception) -> dict | None:
    metadata = _rate_limit_metadata(exc)
    if not metadata:
        return None

    retry_after = metadata.get("retry_after")
    if retry_after:
        reply = (
            f"Huggy is being rate-limited. Tiny free-tier traffic jam. "
            f"Try again in about {retry_after} second(s)."
        )
    else:
        reply = "Huggy is being rate-limited. Tiny free-tier traffic jam. Try again in a moment."

    return {
        "reply": reply,
        "backend_refused": True,
        "accepted_history": [],
        "forwarded_history": [],
        "ignored_history": [],
        "metadata": {"rate_limit": metadata},
    }


def _sanitize_provider_reply(message: str, reply: str, intent: str, catalogue: dict) -> str:
    if validate_frontend_command(reply, catalogue):
        validated = validate_frontend_command(reply, catalogue)
        expected = match_frontend_command(message)
        if intent == "go" and validated == expected:
            reply = validated
        else:
            reply = informational_link_reply(message, catalogue) or "I can point you there—ask me to open or visit it if you'd like to go."
    elif reply.lstrip().startswith(("/navigate", "/open-link", "/open ")):
        reply = "I can only navigate to verified portfolio sections and catalogue links. Ask me about a destination, and I’ll help without guessing."
    else:
        reply = sanitize_response_links(reply, catalogue)
    return reply


def _chat_response(
    message: str,
    chat_history: list[dict] | dict | None = None,
    long_term_context: dict | str | None = None,
    *,
    completion_token_cap: int = 240,
    include_usage: bool = False,
) -> dict:
    creative_allowed = explicit_creative_intent(message)
    if not message.strip():
        return _error_response(
            "Ask me something about Athulya first. I promise this works better with input."
        )

    if word_count(message) > MAX_MESSAGE_WORDS:
        return _error_response(refusal_for_long_message(message))

    try:
        accepted_long_term_context = validate_long_term_context(
            long_term_context,
            MAX_LONG_TERM_WORDS,
        )
    except ContextBudgetError as exc:
        return _error_response(str(exc))

    budgeted = budget_history_newest(
        chat_history,
        max_words=MAX_HISTORY_WORDS,
        max_message_words=MAX_MESSAGE_WORDS,
    )

    rate_limit = {}
    completion_tokens = 0 if include_usage else None
    finish_reason = "stop" if include_usage else None
    incomplete = False
    provider = os.environ.get("HUGGY_PROVIDER", "groq").lower() if include_usage else "groq"
    catalogue = load_catalogue()
    intent = classify_link_intent(message)
    command = match_frontend_command(message)
    if command:
        reply = command
    elif requires_article_clarification(message, catalogue):
        reply = "Which Medium article do you mean? I can help with a specific title from the listed articles."
    elif generic_creative_question(message):
        reply = CREATIVE_SAFE_REPLY
    else:
        huggy = get_huggy()
        if include_usage and provider == "groq":
            usage_result = huggy.answer_with_usage(
                message,
                chat_history_pairs=budgeted.accepted if creative_allowed else [],
                long_term_context=accepted_long_term_context if creative_allowed else "",
                max_output_tokens=completion_token_cap,
            )
            reply = usage_result["reply"]
            completion_tokens = usage_result["completion_tokens"]
            finish_reason = usage_result["finish_reason"]
            rate_limit = usage_result["rate_limit"]
        else:
            reply = huggy.answer(
                message,
                chat_history_pairs=budgeted.accepted if creative_allowed else [],
                long_term_context=accepted_long_term_context if creative_allowed else "",
            )
            completion_tokens = None
            finish_reason = None
            rate_limit = getattr(huggy, "rate_limit_metadata", lambda: {})()
        reply = guard_reply(reply, creative_allowed)
        reply = _sanitize_provider_reply(message, reply, intent, catalogue)

    if include_usage and (finish_reason == "length" or not reply.strip()):
        incomplete = True
        reply = "I couldn't finish that answer within the response limit. Please try a shorter question."
    if not (include_usage and incomplete):
        reply = guard_reply(reply, creative_allowed)
        if creative_allowed and not reply.startswith(("/open-link", "/navigate", "/open ")):
            reply = acknowledge(reply, True)
    return {
        "reply": reply,
        "backend_refused": False,
        "accepted_history": pair_dicts(budgeted.accepted),
        "forwarded_history": pair_dicts(budgeted.rejected),
        "ignored_history": budgeted.ignored,
        "metadata": {
            "accepted_history_words": budgeted.accepted_words,
            "forwarded_history_words": budgeted.rejected_words,
            "max_message_words": MAX_MESSAGE_WORDS,
            "max_history_words": MAX_HISTORY_WORDS,
            "max_long_term_words": MAX_LONG_TERM_WORDS,
            "long_term_context_words": word_count(accepted_long_term_context),
            "rate_limit": rate_limit,
            **({
                "provider": provider,
                "completion_token_cap": completion_token_cap,
                "completion_tokens": completion_tokens,
                "finish_reason": finish_reason,
                **({"error": "incomplete_response"} if incomplete else {}),
            } if include_usage else {}),
        },
    }


def chat_api(
    message: str,
    chat_history: list[dict] | dict | None = None,
    long_term_context: dict | str | None = None,
    request: gr.Request | None = None,
) -> dict:
    if not _authorized(request):
        return _unauthorized_response()
    try:
        return _chat_response(message, chat_history, long_term_context)
    except RuntimeError as exc:
        return _error_response(
            f"{exc} Add it as a Hugging Face Space secret or local environment variable."
        )
    except Exception as exc:
        if rate_limited := _rate_limit_response(exc):
            return rate_limited
        if env_truthy("HUGGY_DEBUG_ERRORS"):
            return _error_response(f"Huggy hit an API error before answering: {exc}")
        return _error_response(
            "Huggy hit an API error before answering. Tiny free-tier dignity crisis. Try again in a moment."
        )


def chat_v2_api(
    message: str,
    chat_history: list[dict] | dict | None = None,
    long_term_context: dict | str | None = None,
    max_output_tokens: int = DEFAULT_GROQ_MAX_OUTPUT_TOKENS,
    expected_provider: str = "groq",
    request: gr.Request | None = None,
) -> dict:
    if not _authorized(request):
        return _unauthorized_response()

    provider = os.environ.get("HUGGY_PROVIDER", "groq").lower()
    integral_cap = (
        max_output_tokens
        if isinstance(max_output_tokens, int) and not isinstance(max_output_tokens, bool)
        else int(max_output_tokens)
        if isinstance(max_output_tokens, float) and max_output_tokens.is_integer()
        else None
    )
    valid_cap = (
        integral_cap is not None
        and 240 <= integral_cap <= 960
        and integral_cap % 240 == 0
        and (provider == "groq" or integral_cap == 240)
    )
    if provider not in {"groq", "gemini"} or expected_provider != provider or not valid_cap:
        refused = _error_response("The requested chat configuration is unavailable.")
        refused["metadata"].update({
            "provider": provider if provider in {"groq", "gemini"} else "unknown",
            "completion_token_cap": 240,
            "completion_tokens": None,
            "finish_reason": None,
            "error": "provider_or_cap_mismatch",
        })
        return refused

    try:
        result = _chat_response(
            message,
            chat_history,
            long_term_context,
            completion_token_cap=integral_cap,
            include_usage=True,
        )
    except RuntimeError as exc:
        result = _error_response(
            f"{exc} Add it as a Hugging Face Space secret or local environment variable."
        )
    except Exception as exc:
        if rate_limited := _rate_limit_response(exc):
            result = rate_limited
        elif env_truthy("HUGGY_DEBUG_ERRORS"):
            result = _error_response(f"Huggy hit an API error before answering: {exc}")
        else:
            result = _error_response(
                "Huggy hit an API error before answering. Tiny free-tier dignity crisis. Try again in a moment."
            )
    result["metadata"].setdefault("provider", provider)
    result["metadata"].setdefault("completion_token_cap", integral_cap)
    result["metadata"].setdefault("completion_tokens", None)
    result["metadata"].setdefault("finish_reason", None)
    return result


def compact_context_api(
    chat_history: list[dict] | dict | None = None,
    previous_long_term_context: dict | str | None = None,
    request: gr.Request | None = None,
) -> dict:
    if not _authorized(request):
        return {
            "long_term_context": {"summary": ""},
            "backend_refused": True,
            "error": "Unauthorized.",
            "accepted_history": [],
            "ignored_end_history": [],
            "ignored_history": [],
            "metadata": {"error": "missing_or_invalid_cloudflare_secret_header"},
        }

    try:
        accepted_long_term_context = validate_long_term_context(
            previous_long_term_context,
            MAX_LONG_TERM_WORDS,
        )
    except ContextBudgetError as exc:
        return {
            "long_term_context": {"summary": ""},
            "backend_refused": True,
            "error": str(exc),
            "accepted_history": [],
            "ignored_end_history": [],
            "ignored_history": [],
            "metadata": {"max_long_term_words": MAX_LONG_TERM_WORDS},
        }

    budgeted = budget_history_oldest(
        chat_history,
        max_words=COMPACT_HISTORY_WORDS,
        max_message_words=MAX_MESSAGE_WORDS,
    )
    if not budgeted.accepted and not accepted_long_term_context:
        return {
            "long_term_context": {"summary": ""},
            "backend_refused": False,
            "accepted_history": [],
            "ignored_end_history": pair_dicts(budgeted.rejected),
            "ignored_history": budgeted.ignored,
            "metadata": {
                "accepted_history_words": 0,
                "ignored_end_history_words": budgeted.rejected_words,
                "compact_history_word_limit": COMPACT_HISTORY_WORDS,
                "target_words": COMPACT_TARGET_WORDS,
            },
        }

    try:
        huggy = get_huggy()
        compacted = huggy.compact_context(
            previous_long_term_context=accepted_long_term_context,
            chat_history_pairs=budgeted.accepted,
            target_words=COMPACT_TARGET_WORDS,
        )
    except RuntimeError as exc:
        return {
            "long_term_context": {"summary": ""},
            "backend_refused": True,
            "error": f"{exc} Add it as a Hugging Face Space secret or local environment variable.",
            "accepted_history": pair_dicts(budgeted.accepted),
            "ignored_end_history": pair_dicts(budgeted.rejected),
            "ignored_history": budgeted.ignored,
            "metadata": {"target_words": COMPACT_TARGET_WORDS},
        }
    except Exception as exc:
        if rate_limited := _rate_limit_response(exc):
            return {
                "long_term_context": {"summary": ""},
                "backend_refused": True,
                "error": rate_limited["reply"],
                "accepted_history": pair_dicts(budgeted.accepted),
                "ignored_end_history": pair_dicts(budgeted.rejected),
                "ignored_history": budgeted.ignored,
                "metadata": rate_limited["metadata"],
            }
        error = f"Huggy hit an API error during compaction: {exc}" if env_truthy("HUGGY_DEBUG_ERRORS") else "Huggy hit an API error during compaction."
        return {
            "long_term_context": {"summary": ""},
            "backend_refused": True,
            "error": error,
            "accepted_history": pair_dicts(budgeted.accepted),
            "ignored_end_history": pair_dicts(budgeted.rejected),
            "ignored_history": budgeted.ignored,
            "metadata": {"target_words": COMPACT_TARGET_WORDS},
        }

    return {
        "long_term_context": {"summary": compacted},
        "backend_refused": False,
        "accepted_history": pair_dicts(budgeted.accepted),
        "ignored_end_history": pair_dicts(budgeted.rejected),
        "ignored_history": budgeted.ignored,
        "metadata": {
            "accepted_history_words": budgeted.accepted_words,
            "ignored_end_history_words": budgeted.rejected_words,
            "compact_history_word_limit": COMPACT_HISTORY_WORDS,
            "target_words": COMPACT_TARGET_WORDS,
            "previous_long_term_context_words": word_count(accepted_long_term_context),
            "new_long_term_context_words": word_count(compacted),
            "rate_limit": getattr(huggy, "rate_limit_metadata", lambda: {})(),
        },
    }


def respond(message: str, history: list[dict] | None = None):
    if not message.strip():
        yield "Ask me something about Athulya first. I promise this works better with input."
        return

    try:
        if word_count(message) > MAX_MESSAGE_WORDS:
            yield refusal_for_long_message(message)
            return

        budgeted = budget_history_newest(
            history,
            max_words=MAX_HISTORY_WORDS,
            max_message_words=MAX_MESSAGE_WORDS,
        )
        if command := match_frontend_command(message):
            yield command
            return

        answer = ""
        for text in get_huggy().stream(message, chat_history_pairs=budgeted.accepted):
            answer += text
            yield answer
    except RuntimeError as exc:
        yield f"{exc} Add it as a Hugging Face Space secret or local environment variable."
    except Exception as exc:
        if rate_limited := _rate_limit_response(exc):
            yield rate_limited["reply"]
            return
        if env_truthy("HUGGY_DEBUG_ERRORS"):
            yield f"Huggy hit an API error before answering: {exc}"
        else:
            yield "Huggy hit an API error before answering. Tiny free-tier dignity crisis. Try again in a moment."


get_huggy()

with gr.Blocks(title="Huggy") as demo:
    if API_ONLY:
        gr.Markdown(
            f"# Huggy API\n\nThis Hugging Face Space is an API-only backend for Athulya Weerakoon's portfolio assistant.\n\nVisit {PORTFOLIO_URL} to use the chatbot."
        )
    else:
        gr.ChatInterface(
            fn=respond,
            title="Huggy",
            description="Athulya's portfolio assistant.",
        )

    with gr.Group(visible=not API_ONLY):
        with gr.Accordion("API utilities", open=False):
            gr.Markdown(
                "Use these for the portfolio frontend. Chat keeps the newest full turns and forwards older overflow. Compaction keeps the oldest overflow and ignores newer overflow."
            )
            with gr.Tab("Chat API"):
                chat_message = gr.Textbox(label="Message")
                chat_history = gr.JSON(label="Chat history")
                chat_long_term_context = gr.JSON(label="Long-term context")
                chat_output = gr.JSON(label="Response")
                chat_button = gr.Button("Send")
                chat_v2_cap = gr.Number(value=240, precision=0, label="Completion token cap")
                chat_v2_provider = gr.Textbox(value="groq", label="Expected provider")
                chat_v2_output = gr.JSON(label="Chat v2 response")
                chat_v2_button = gr.Button("Send (v2)")
            with gr.Tab("Compact Context API"):
                compact_history = gr.JSON(label="History to compact")
                previous_context = gr.JSON(label="Previous long-term context")
                compact_output = gr.JSON(label="Compacted context")
                compact_button = gr.Button("Compact")

    chat_button.click(
        chat_api,
        inputs=[chat_message, chat_history, chat_long_term_context],
        outputs=chat_output,
        api_name="chat",
        api_visibility="public",
    )

    chat_v2_button.click(
        chat_v2_api,
        inputs=[chat_message, chat_history, chat_long_term_context, chat_v2_cap, chat_v2_provider],
        outputs=chat_v2_output,
        api_name="chat_v2",
        api_visibility="public",
    )

    compact_button.click(
        compact_context_api,
        inputs=[compact_history, previous_context],
        outputs=compact_output,
        api_name="compact_context",
        api_visibility="public",
    )


if __name__ == "__main__":
    demo.launch(footer_links=[] if API_ONLY else None)
