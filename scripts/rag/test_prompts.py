import json
import unittest
from pathlib import Path

import chat_gemini
import chat_groq

ROOT = Path(__file__).resolve().parent
FIXTURES = json.loads((ROOT / "prompt_fixtures.json").read_text(encoding="utf-8"))


class PromptFixturesTest(unittest.TestCase):
    def test_both_providers_match_pre_refactor_prompt_outputs(self):
        cases = {
            "prompt_empty_wattpad_False": lambda module: module.build_prompt(
                "hello", "instructions", "", "", "", include_wattpad=False
            ),
            "prompt_empty_wattpad_True": lambda module: module.build_prompt(
                "hello", "instructions", "", "", "", include_wattpad=True
            ),
            "prompt_populated_wattpad_False": lambda module: module.build_prompt(
                "question", "chatbot instructions", "retrieved fact",
                "user: old question\nassistant: old answer", "durable preference",
                include_wattpad=False,
            ),
            "prompt_populated_wattpad_True": lambda module: module.build_prompt(
                "question", "chatbot instructions", "retrieved fact",
                "user: old question\nassistant: old answer", "durable preference",
                include_wattpad=True,
            ),
            "compaction_empty": lambda module: module.build_compaction_prompt(
                "instructions", "", "", 120
            ),
            "compaction_populated": lambda module: module.build_compaction_prompt(
                "instructions", "old memory", "accepted dialogue", 120
            ),
            "compaction_minimum_target": lambda module: module.build_compaction_prompt(
                "instructions", "", "", 1
            ),
        }
        for module in (chat_groq, chat_gemini):
            for name, build in cases.items():
                with self.subTest(provider=module.__name__, fixture=name):
                    self.assertEqual(build(module), FIXTURES[name])

    def test_provider_prompt_exports_are_same_functions(self):
        self.assertIs(chat_groq.build_prompt, chat_gemini.build_prompt)
        self.assertIs(chat_groq.build_compaction_prompt, chat_gemini.build_compaction_prompt)


if __name__ == "__main__":
    unittest.main()
