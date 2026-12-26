import unittest

from commands import (
    classify_link_intent, load_catalogue, match_frontend_command,
    sanitize_response_links, validate_frontend_command,
)
from chat_groq import build_prompt as build_groq_prompt
from chat_gemini import build_prompt as build_gemini_prompt


class CommandsTest(unittest.TestCase):
    def test_catalogue_and_exact_commands(self):
        catalogue = load_catalogue()
        self.assertEqual(len(catalogue["links"]), 16)
        self.assertEqual(match_frontend_command("go to projects"), "/navigate projects")
        self.assertEqual(match_frontend_command("show me projects"), "/navigate projects")
        self.assertEqual(match_frontend_command("open his Medium"), "/open-link https://medium.com/@athulyaweerakoon")
        self.assertIsNone(match_frontend_command("show me his projects"))
        self.assertEqual(match_frontend_command("go to blog"), "/navigate articles")
        self.assertEqual(match_frontend_command("show me experience"), "/navigate experience")
        self.assertIsNone(match_frontend_command("what is the Medium link?"))
        self.assertIsNone(match_frontend_command("show me the GitHub link"))
        self.assertIsNone(match_frontend_command("open github and medium"))
        self.assertIsNone(match_frontend_command("show me projects and open GitHub"))
        self.assertIsNone(match_frontend_command("don't open GitHub"))
        self.assertIsNone(match_frontend_command("do not visit Medium"))
        self.assertIsNone(match_frontend_command("show me how to open GitHub"))
        self.assertIsNone(match_frontend_command("open the Medium article"))
        article_command = "/open-link https://medium.com/@athulyaweerakoon/every-developer-should-learn-rust-at-least-once-281aecf9135d"
        self.assertEqual(match_frontend_command("open Medium article Every Developer Should Learn Rust at Least Once"), article_command)
        self.assertEqual(match_frontend_command("open article Every Developer Should Learn Rust at Least Once"), article_command)
        self.assertIsNone(match_frontend_command("open GitHub and Medium article Every Developer Should Learn Rust at Least Once"))
        self.assertIsNone(match_frontend_command("open Medium and article Every Developer Should Learn Rust at Least Once"))
        self.assertIsNone(match_frontend_command("open github https://medium.com/@athulyaweerakoon"))
        self.assertIsNone(match_frontend_command("open https://github.com/AthulyaWeerakoon https://medium.com/@athulyaweerakoon"))
        self.assertEqual(match_frontend_command("open GitHub https://github.com/AthulyaWeerakoon"), "/open-link https://github.com/AthulyaWeerakoon")
        for link in load_catalogue()["links"]:
            self.assertEqual(match_frontend_command(f"open {link['url']}"), f"/open-link {link['url']}")
        self.assertIsNone(match_frontend_command("open https://github.com/AthulyaWeerakoon.evil"))

    def test_provider_prompts_use_catalogue_and_intent_rule(self):
        for build_prompt in (build_groq_prompt, build_gemini_prompt):
            prompt = build_prompt("what is the Medium link?", "context", "knowledge")
            self.assertIn("https://medium.com/@athulyaweerakoon", prompt)
            self.assertIn("information-only questions never open a tab", prompt)

    def test_validate_and_sanitize(self):
        self.assertIsNone(validate_frontend_command("/open-link https://github.com/AthulyaWeerakoon.evil"))
        self.assertIsNone(validate_frontend_command("Here: /open-link https://github.com/AthulyaWeerakoon"))
        self.assertIsNone(validate_frontend_command("/open-link mailto:owner@example.com"))
        safe = "[GitHub](https://github.com/AthulyaWeerakoon)"
        self.assertEqual(sanitize_response_links(safe), safe)
        self.assertEqual(sanitize_response_links("See https://example.com/a"), "See https://example.com/a")
        self.assertEqual(classify_link_intent("what is the Medium link?"), "info")
        self.assertEqual(sanitize_response_links("See [Medium](https://medium.com/@athulyaweerakoon)"), "See [Medium](https://medium.com/@athulyaweerakoon)")
        self.assertEqual(sanitize_response_links("[bad](javascript:alert(1))"), "[bad](javascript:alert(1))")


if __name__ == "__main__":
    unittest.main()
