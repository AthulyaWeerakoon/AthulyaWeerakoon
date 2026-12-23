import ast
import unittest
from pathlib import Path
from types import SimpleNamespace

import commands


ROOT = Path(__file__).resolve().parents[2]
_APP_TREE = ast.parse((ROOT / "app.py").read_text(encoding="utf-8"))
_CHAT_NODE = next(node for node in _APP_TREE.body if isinstance(node, ast.FunctionDef) and node.name == "_chat_response")


class ModelStub:
    def __init__(self, reply):
        self.reply = reply
        self.calls = 0

    def answer(self, *args, **kwargs):
        self.calls += 1
        return self.reply

    def rate_limit_metadata(self):
        return {}


def make_chat(reply):
    budget = SimpleNamespace(accepted=[], rejected=[], ignored=[], accepted_words=0, rejected_words=0)
    model = ModelStub(reply)
    namespace = {
        **vars(commands),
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
    module = ast.Module(body=[_CHAT_NODE], type_ignores=[])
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

    def test_ambiguous_medium_article_request_is_clarified(self):
        chat = make_chat("/open-link https://medium.com/@athulyaweerakoon")
        result = chat("open the Medium article")
        self.assertEqual(chat.model.calls, 0)
        self.assertIn("Which Medium article", result["reply"])
        self.assertNotIn("/open-link", result["reply"])


if __name__ == "__main__":
    unittest.main()
