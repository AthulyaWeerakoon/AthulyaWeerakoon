import unittest
from pathlib import Path

from commands import catalogue_prompt_block
from chat_groq import build_prompt as groq_build_prompt
from chat_gemini import build_prompt as gemini_build_prompt
from chat_groq import HuggyGroq
from chat_gemini import HuggyGemini
from creative_policy import (SAFE_REPLY, ACK, acknowledge, explicit_creative_intent, generic_creative_question, contains_protected_creative_data, guard_reply)


class CreativePolicyTests(unittest.TestCase):
    def test_intent_is_explicit_current_message_and_boundary_limited(self):
        for message in ("WATTPAD please", "AtleeBugs", "Triagon   Origins", "Hall of Ivory", "A Hundred Years"):
            self.assertTrue(explicit_creative_intent(message), message)
        for message in ("I like writing", "tell me stories", "wattpadd", "Hall of Ivory-like", "what are hobbies", "Don't mention Wattpad", "do not open Hall of Ivory", "He worked for a hundred years", "I waited for a hundred years", "He wrote for a hundred years"):
            self.assertFalse(explicit_creative_intent(message), message)
        self.assertTrue(explicit_creative_intent("Tell me about the story A Hundred Years"))
        self.assertTrue(explicit_creative_intent("Did Athulya write A Hundred Years?"))
        self.assertTrue(explicit_creative_intent("Did he write the story A Hundred Years?"))
        self.assertFalse(explicit_creative_intent("Athulya wrote for a hundred years."))
        self.assertTrue(generic_creative_question("What fiction has he written?"))
        self.assertTrue(generic_creative_question("What has Athulya written?"))
        self.assertFalse(generic_creative_question("What Medium articles has he written?"))
        self.assertFalse(generic_creative_question("Tell me about his professional writing experience"))
        self.assertFalse(generic_creative_question("Does Athulya write code?"))

    def test_acknowledgement_is_once_and_skips_refusals_and_commands(self):
        self.assertTrue(acknowledge("A substantive fact.", True).startswith(ACK))
        self.assertEqual(acknowledge(ACK + "A fact.", True), ACK + "A fact.")
        self.assertEqual(acknowledge("I can't discuss that.", True), "I can't discuss that.")
        self.assertEqual(acknowledge("/open-link https://example.test", True), "/open-link https://example.test")

    def test_catalogue_and_provider_prompts_suppress_wattpad_without_intent(self):
        catalogue = catalogue_prompt_block(include_wattpad=False)
        self.assertNotIn("wattpad.com", catalogue)
        self.assertIn("wattpad.com", catalogue_prompt_block(include_wattpad=True))
        for builder in (groq_build_prompt, gemini_build_prompt):
            prompt = builder("What are his hobbies?", "instructions", "", include_wattpad=False)
            self.assertNotIn("wattpad.com", prompt)

    def test_provider_prompt_keeps_history_retrieval_separate_from_current_intent(self):
        for provider in (HuggyGroq, HuggyGemini):
            model = provider.__new__(provider)
            model.chatbot_context = "instructions"
            captured = {}
            def retrieve(query, *, intent_message=None):
                captured.update(query=query, intent=intent_message)
                return ""
            model.retrieved_context_for = retrieve
            prompt = model.prompt_for(
                "What are his hobbies?", retrieval_query="prior turn: Triagon Origins; current: hobbies",
                intent_message="What are his hobbies?",
            )
            self.assertEqual(captured["intent"], "What are his hobbies?")
            self.assertIn("prior turn: Triagon Origins", captured["query"])
            self.assertNotIn("wattpad.com", prompt)

    def test_both_providers_strip_history_and_memory_on_unauthorized_stream(self):
        context = (Path(__file__).resolve().parents[2] / "knowledge/huggy-chatbot-context.md").read_text()
        for provider in (HuggyGroq, HuggyGemini):
            model = provider.__new__(provider)
            model.verbose = False
            model.chatbot_context = context
            captured = {}
            model.retrieved_context_for = lambda query, **kwargs: ""
            def generate(prompt):
                captured["prompt"] = prompt
                return iter(["safe answer"])
            model.stream_prompt = generate
            text = "".join(model.stream(
                "Tell me about his career",
                chat_history_pairs=[("Hall of Ivory", "Turren and Jasmine")],
                long_term_context="Triagon Origins",
            ))
            self.assertEqual(text, "safe answer")
            self.assertNotIn("Triagon Origins", captured["prompt"])
            self.assertNotIn("Hall of Ivory", captured["prompt"])
            self.assertNotIn("Jasmine", captured["prompt"])

    def test_direct_provider_gates_duration_and_exact_title_requests(self):
        for provider in (HuggyGroq, HuggyGemini):
            for message, permitted in (
                ("Did Athulya write A Hundred Years?", True),
                ("Did he write the story A Hundred Years?", True),
                ("Did he work for a hundred years?", False),
            ):
                with self.subTest(provider=provider.__name__, message=message):
                    model = provider.__new__(provider)
                    model.verbose = False
                    model.chatbot_context = "Name-free instructions."
                    model.retrieved_context_for = lambda query, **kwargs: ""
                    prompts = []
                    model.stream_prompt = lambda prompt: prompts.append(prompt) or iter(["answer"])
                    output = "".join(model.stream(message))
                    self.assertEqual(bool(prompts), not generic_creative_question(message))
                    if permitted:
                        self.assertIn("wattpad.com", prompts[0])
                        self.assertTrue(output.startswith(ACK))
                    else:
                        self.assertNotIn("wattpad.com", prompts[0])
                        self.assertEqual(output, "answer")

    def test_provider_generic_creative_request_never_calls_model(self):
        for provider in (HuggyGroq, HuggyGemini):
            model = provider.__new__(provider)
            model.verbose = False
            model.stream_prompt = lambda prompt: self.fail("generic creative request reached provider")
            self.assertEqual("".join(model.stream("What fiction does he write?")), SAFE_REPLY)

    def test_stream_buffers_unauthorized_model_text_before_emitting(self):
        model = HuggyGroq.__new__(HuggyGroq)
        model.verbose = False
        model.prompt_for = lambda *args, **kwargs: "mock"
        model.stream_prompt = lambda prompt: iter(["Watt", "pad says ", "Hall of Ivory"])
        chunks = list(model.stream("tell me about hobbies"))
        self.assertEqual(len(chunks), 1)
        self.assertNotIn("Wattpad", "".join(chunks))

    def test_protected_content_is_guarded(self):
        for text in ("My Wattpad profile", "Triagon Origins", "Hall of Ivory", "A Hundred Years", "a widowed soldier", "https://www.wattpad.com/user/AtleeBugs"):
            self.assertTrue(contains_protected_creative_data(text), text)
            self.assertNotIn(text, guard_reply(text, False))
        self.assertEqual(guard_reply("A Medium article about writing.", False), "A Medium article about writing.")
        self.assertFalse(contains_protected_creative_data("I like to fall in love."))
        for plot in (
            "a shattered omniverse", "long-lost group of friends", "the curse kills them each time they fall in love",
            "Ellie, Mauk, and Lyla", "Jasmine meets Ethan in the Andes during a summer internship",
            "Turren is the godslayer of Thales", "a once-companion is imprisoned in a world beyond reach",
            "nightmare cities and a fatal prophecy", "a guilt-ridden cyborg and engineered revolutionary",
        ):
            self.assertTrue(contains_protected_creative_data(plot), plot)
        self.assertFalse(contains_protected_creative_data("This is a safe answer about professional work."))


if __name__ == "__main__":
    unittest.main()
