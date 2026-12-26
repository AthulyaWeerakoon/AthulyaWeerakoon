import ast
import unittest
from pathlib import Path
from types import SimpleNamespace

import commands
from creative_policy import SAFE_REPLY, acknowledge, explicit_creative_intent, generic_creative_question, guard_reply
from chat_groq import HuggyGroq

ROOT = Path(__file__).resolve().parents[2]
APP_TREE = ast.parse((ROOT / "app.py").read_text(encoding="utf-8"))


def app_function(name, namespace):
    node = next(item for item in APP_TREE.body if isinstance(item, ast.FunctionDef) and item.name == name)
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(ROOT / "app.py"), "exec"), namespace)
    return namespace[name]


class ChatV2Test(unittest.TestCase):
    def setUp(self):
        self.inference_calls = []
        self.namespace = {
            "gr": SimpleNamespace(Request=object),
            "DEFAULT_GROQ_MAX_OUTPUT_TOKENS": 240,
            "os": SimpleNamespace(environ={"HUGGY_PROVIDER": "groq"}),
            "_authorized": lambda request: True,
            "_unauthorized_response": lambda: {"backend_refused": True, "metadata": {}},
            "_error_response": lambda message: {"reply": message, "backend_refused": True, "metadata": {}},
            "_chat_response": self.chat_response,
            "_rate_limit_response": lambda exc: None,
            "env_truthy": lambda name: False,
        }
        self.chat_v2 = app_function("chat_v2_api", self.namespace)

    def chat_response(self, *args, **kwargs):
        self.inference_calls.append((args, kwargs))
        return {"reply": "answer", "backend_refused": False, "metadata": {"rate_limit": {"headers": {"retry-after": "2"}}}}

    def test_invalid_cap_or_provider_refuses_before_inference(self):
        for cap, provider in ((239, "groq"), (481, "groq"), (1200, "groq"), (480, "gemini"), (240, "other")):
            with self.subTest(cap=cap, provider=provider):
                result = self.chat_v2("hello", max_output_tokens=cap, expected_provider=provider)
                self.assertTrue(result["backend_refused"])
                self.assertEqual(result["metadata"]["error"], "provider_or_cap_mismatch")
        self.assertEqual(self.inference_calls, [])

    def test_chat_v2_uses_current_message_for_creative_guard_not_history(self):
        self.namespace["_chat_response"] = lambda message, *args, **kwargs: {
            "reply": guard_reply("Hall of Ivory", explicit_creative_intent(message)),
            "backend_refused": False, "metadata": {},
        }
        denied = self.chat_v2("What are his hobbies?", chat_history=[{"user": "Hall of Ivory", "assistant": "..."}], max_output_tokens=240, expected_provider="groq")
        self.assertNotIn("Hall of Ivory", denied["reply"])
        allowed = self.chat_v2("Tell me about Hall of Ivory", max_output_tokens=240, expected_provider="groq")
        self.assertEqual(allowed["reply"], "Hall of Ivory")

    def test_valid_groq_cap_is_forwarded_and_metadata_preserved(self):
        result = self.chat_v2("hello", max_output_tokens=960, expected_provider="groq")
        self.assertEqual(self.inference_calls[0][1]["completion_token_cap"], 960)
        self.assertEqual(result["metadata"]["completion_token_cap"], 960)
        self.assertEqual(result["metadata"]["provider"], "groq")
        self.assertIn("headers", result["metadata"]["rate_limit"])

    def test_gemini_accepts_only_baseline_and_authorization_precedes_inference(self):
        self.namespace["os"].environ["HUGGY_PROVIDER"] = "gemini"
        result = self.chat_v2("hello", max_output_tokens=240, expected_provider="gemini")
        self.assertEqual(result["metadata"]["provider"], "gemini")
        self.assertIsNone(result["metadata"]["completion_tokens"])
        self.assertEqual(len(self.inference_calls), 1)
        self.namespace["_authorized"] = lambda request: False
        unauthorized = self.chat_v2("hello", max_output_tokens=240, expected_provider="gemini")
        self.assertTrue(unauthorized["backend_refused"])
        self.assertEqual(len(self.inference_calls), 1)

    def test_gemini_constructor_cap_is_bounded_even_when_env_requests_960(self):
        node = next(item for item in APP_TREE.body if isinstance(item, ast.FunctionDef) and item.name == "get_huggy")
        captured = {}
        class GeminiStub:
            def __init__(self, **kwargs): captured.update(kwargs)
        namespace = {
            "os": SimpleNamespace(environ={"HUGGY_PROVIDER": "gemini", "HUGGY_MAX_OUTPUT_TOKENS": "960"}),
            "ROOT": ROOT,
            "_huggy": None,
            "HuggyGemini": GeminiStub,
            "HuggyGroq": object,
            "DEFAULT_GROQ_MAX_OUTPUT_TOKENS": 240,
            "DEFAULT_GROQ_MODEL": "mock",
            "DEFAULT_GEMINI_MODEL": "mock-gemini",
            "env_truthy": lambda _key: False,
        }
        exec(compile(ast.Module(body=[node], type_ignores=[]), str(ROOT / "app.py"), "exec"), namespace)
        namespace["get_huggy"]()
        self.assertEqual(captured["max_output_tokens"], 240)

    def test_length_empty_and_partial_command_outputs_are_safe_and_retain_usage(self):
        def run(reply, completion_tokens, finish_reason):
            node = next(item for item in APP_TREE.body if isinstance(item, ast.FunctionDef) and item.name == "_chat_response")
            helper = next(item for item in APP_TREE.body if isinstance(item, ast.FunctionDef) and item.name == "_sanitize_provider_reply")
            budget = SimpleNamespace(accepted=[], rejected=[], ignored=[], accepted_words=0, rejected_words=0)
            model = SimpleNamespace(answer_with_usage=lambda *args, **kwargs: {
                "reply": reply, "completion_tokens": completion_tokens,
                "finish_reason": finish_reason, "rate_limit": {},
            })
            namespace = {
                **vars(commands),
                "acknowledge": acknowledge,
                "CREATIVE_SAFE_REPLY": SAFE_REPLY,
                "generic_creative_question": generic_creative_question,
                "explicit_creative_intent": explicit_creative_intent,
                "guard_reply": guard_reply,
                "os": SimpleNamespace(environ={"HUGGY_PROVIDER": "groq"}),
                "word_count": lambda value: len(value.split()),
                "MAX_MESSAGE_WORDS": 120,
                "MAX_HISTORY_WORDS": 400,
                "MAX_LONG_TERM_WORDS": 200,
                "ContextBudgetError": ValueError,
                "validate_long_term_context": lambda value, limit: "",
                "budget_history_newest": lambda *args, **kwargs: budget,
                "pair_dicts": lambda value: value,
                "get_huggy": lambda: model,
            }
            exec(compile(ast.Module(body=[helper, node], type_ignores=[]), str(ROOT / "app.py"), "exec"), namespace)
            return namespace["_chat_response"]("tell me something", include_usage=True, completion_token_cap=480)

        for reply, usage, reason in (("partial model text", 41, "length"), ("/navigate pro", 19, "length"), ("", 7, "stop")):
            with self.subTest(reply=reply, reason=reason):
                result = run(reply, usage, reason)
                self.assertFalse(result["reply"].startswith("/"))
                self.assertIn("couldn't finish", result["reply"])
                self.assertEqual(result["metadata"]["completion_tokens"], usage)
                self.assertEqual(result["metadata"]["finish_reason"], reason)
                self.assertEqual(result["metadata"]["completion_token_cap"], 480)
                self.assertEqual(result["metadata"]["error"], "incomplete_response")
                self.assertFalse(result["backend_refused"])

    def test_provider_reply_sanitizer_preserves_command_and_link_handling(self):
        helper = app_function("_sanitize_provider_reply", vars(commands).copy())
        catalogue = commands.load_catalogue()
        self.assertEqual(
            helper("open projects", "/navigate projects", "go", catalogue),
            commands.match_frontend_command("open projects"),
        )
        self.assertEqual(helper("what is the Medium link?", "/navigate projects", "info", catalogue), commands.informational_link_reply("what is the Medium link?", catalogue))
        self.assertIn("only navigate to verified", helper("hello", "/navigate unknown", "unknown", catalogue))
        self.assertEqual(helper("hello", "a raw answer", "unknown", catalogue), "a raw answer")

    def test_gradio_inputs_keep_legacy_three_and_v2_five(self):
        clicks = [node for node in ast.walk(APP_TREE) if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "click"]
        by_name = {next(k.value.value for k in call.keywords if k.arg == "api_name"): call for call in clicks}
        legacy_inputs = next(k.value for k in by_name["chat"].keywords if k.arg == "inputs")
        v2_inputs = next(k.value for k in by_name["chat_v2"].keywords if k.arg == "inputs")
        self.assertEqual(len(legacy_inputs.elts), 3)
        self.assertEqual(len(v2_inputs.elts), 5)


class GroqUsageTest(unittest.TestCase):
    def test_one_raw_nonstreaming_call_returns_local_usage_and_rate_headers(self):
        class Endpoint:
            def __init__(self): self.kwargs = None
            def create(self, **kwargs):
                self.kwargs = kwargs
                return SimpleNamespace(
                    status_code=200,
                    headers={"x-ratelimit-remaining-requests": "8"},
                    parse=lambda: SimpleNamespace(
                        choices=[SimpleNamespace(message=SimpleNamespace(content="hello"), finish_reason="stop")],
                        usage=SimpleNamespace(completion_tokens=17),
                    ),
                )
        endpoint = Endpoint()
        model = HuggyGroq.__new__(HuggyGroq)
        model.client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(with_raw_response=SimpleNamespace(create=endpoint.create))))
        model.model = "mock-model"
        model.max_output_tokens = 240
        model.prompt_for = lambda *args, **kwargs: "prompt"
        result = model.answer_with_usage("hello", max_output_tokens=480)
        self.assertEqual((result["reply"], result["completion_tokens"], result["finish_reason"]), ("hello", 17, "stop"))
        self.assertEqual(endpoint.kwargs["max_completion_tokens"], 480)
        self.assertFalse(endpoint.kwargs["stream"])
        self.assertEqual(result["rate_limit"]["headers"]["x-ratelimit-remaining-requests"], "8")


if __name__ == "__main__":
    unittest.main()
