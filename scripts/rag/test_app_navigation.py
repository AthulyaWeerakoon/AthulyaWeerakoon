import ast
import unittest
from pathlib import Path
from types import SimpleNamespace

import commands
from creative_policy import ACK, SAFE_REPLY, acknowledge, explicit_creative_intent, generic_creative_question, guard_reply


ROOT = Path(__file__).resolve().parents[2]
_APP_TREE = ast.parse((ROOT / "app.py").read_text(encoding="utf-8"))
_CHAT_NODE = next(node for node in _APP_TREE.body if isinstance(node, ast.FunctionDef) and node.name == "_chat_response")
_SANITIZE_NODE = next(node for node in _APP_TREE.body if isinstance(node, ast.FunctionDef) and node.name == "_sanitize_provider_reply")


class ModelStub:
    def __init__(self, reply):
        self.reply = reply
        self.calls = 0
        self.last_args = None

    def answer(self, *args, **kwargs):
        self.calls += 1
        self.last_args = (args, kwargs)
        return self.reply

    def rate_limit_metadata(self):
        return {}


def make_chat(reply):
    budget = SimpleNamespace(accepted=[], rejected=[], ignored=[], accepted_words=0, rejected_words=0)
    model = ModelStub(reply)
    namespace = {
        **vars(commands),
        "acknowledge": acknowledge,
        "CREATIVE_SAFE_REPLY": SAFE_REPLY,
        "generic_creative_question": generic_creative_question,
        "explicit_creative_intent": explicit_creative_intent,
        "guard_reply": guard_reply,
        "os": SimpleNamespace(environ={"HUGGY_PROVIDER": "groq"}),
        "word_count": lambda text: len(text.split()),
        "MAX_MESSAGE_WORDS": 120,
        "MAX_HISTORY_WORDS": 400,
        "MAX_LONG_TERM_WORDS": 200,
        "ContextBudgetError": ValueError,
        "validate_long_term_context": lambda value, limit: "",
        "budget_history_newest": lambda *args, **kwargs: budget,
        "pair_dicts": lambda value: value,
        "get_huggy": lambda: model,
    }
    module = ast.Module(body=[_SANITIZE_NODE, _CHAT_NODE], type_ignores=[])
    exec(compile(module, str(ROOT / "app.py"), "exec"), namespace)
    chat = namespace["_chat_response"]
    chat.model = model
    return chat


class AppNavigationTest(unittest.TestCase):
    def test_invalid_model_command_becomes_friendly_prose(self):
        result = make_chat("/open-link https://github.com.evil.example/")("open a project profile")
        self.assertFalse(result["reply"].startswith("/"))
        self.assertNotIn("evil.example", result["reply"])

    def test_model_commands_do_not_override_information_intent(self):
        result = make_chat("/open-link https://medium.com/@athulyaweerakoon")("what is the Medium link?")
        self.assertEqual(result["reply"], "Here you go: [Medium](https://medium.com/@athulyaweerakoon)")
        result = make_chat("/navigate projects")("what projects has Athulya built?")
        self.assertFalse(result["reply"].startswith("/navigate"))

    def test_explicit_go_uses_only_the_matching_deterministic_command(self):
        result = make_chat("This model output must not be needed")("open GitHub")
        self.assertEqual(result["reply"], "/open-link https://github.com/AthulyaWeerakoon")

    def test_named_medium_article_uses_its_catalogue_entry(self):
        chat = make_chat("not used")
        result = chat("open Medium article Every Developer Should Learn Rust at Least Once")
        self.assertEqual(result["reply"], "/open-link https://medium.com/@athulyaweerakoon/every-developer-should-learn-rust-at-least-once-281aecf9135d")
        self.assertEqual(chat.model.calls, 0)

    def test_generic_creative_question_uses_safe_reply_without_provider_call(self):
        chat = make_chat("should not be used")
        result = chat("What stories has Athulya written?")
        self.assertEqual(result["reply"], SAFE_REPLY)
        self.assertEqual(chat.model.calls, 0)
        v2 = chat("Does Athulya write fiction?", include_usage=True)
        self.assertEqual(v2["reply"], SAFE_REPLY)
        self.assertEqual(v2["metadata"]["completion_tokens"], 0)
        self.assertEqual(v2["metadata"]["finish_reason"], "stop")
        self.assertEqual(chat.model.calls, 0)

    def test_unauthorized_hallucinated_fiction_is_replaced_and_explicit_reply_acknowledged(self):
        for hallucination in (
            "Wattpad says Triagon Origins follows a widowed soldier.",
            "Hall of Ivory follows Turren, Ellie, Mauk, and Lyla.",
            "Jasmine meets Ethan in the Andes during a summer internship.",
        ):
            chat = make_chat(hallucination)
            denied = chat("tell me about his career", chat_history=[{"user": "Hall of Ivory", "assistant": "Turren"}], long_term_context={"summary": "Jasmine in the Andes"})
            self.assertNotIn("Wattpad", denied["reply"])
            self.assertNotIn("Jasmine", denied["reply"])
            self.assertNotIn("Turren", denied["reply"])
            self.assertEqual(chat.model.last_args[1]["chat_history_pairs"], [])
            self.assertEqual(chat.model.last_args[1]["long_term_context"], "")
        allowed = make_chat("A Hundred Years is a story.")("Did Athulya write A Hundred Years?")
        self.assertTrue(allowed["reply"].startswith(ACK))
        ordinary_duration = make_chat("safe factual answer")("Did he work for a hundred years?")
        self.assertNotIn("secret writing shelf", ordinary_duration["reply"])

    def test_explicit_catalogue_command_is_not_acknowledged(self):
        result = make_chat("unused")("open Wattpad")
        self.assertEqual(result["reply"], "/open-link https://www.wattpad.com/user/AtleeBugs")

    def test_ambiguous_medium_article_request_is_clarified(self):
        chat = make_chat("/open-link https://medium.com/@athulyaweerakoon")
        result = chat("open the Medium article")
        self.assertEqual(chat.model.calls, 0)
        self.assertIn("Which Medium article", result["reply"])
        self.assertNotIn("/open-link", result["reply"])


if __name__ == "__main__":
    unittest.main()
