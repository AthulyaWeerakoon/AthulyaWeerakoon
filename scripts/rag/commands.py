"""Validated Huggy command and link handling."""
from __future__ import annotations

import html
import json
import re
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
SECTIONS = ["about", "articles", "projects", "experience", "skills", "education"]
SECTION_ALIASES = {
    "about": ["about", "intro", "introduction", "profile"],
    "articles": ["articles", "article", "blog", "blogs", "writing", "writings"],
    "projects": ["projects", "project", "portfolio work"],
    "experience": ["experience", "experiences", "work experience", "career", "jobs", "internship"],
    "skills": ["skills", "skill", "tech stack", "technologies", "tools"],
    "education": ["education", "educational", "degree", "university", "studies"],
}
CATALOGUE_PATH = next(
    (parent / "knowledge" / "huggy-link-catalogue.json" for parent in Path(__file__).resolve().parents
     if (parent / "knowledge" / "huggy-link-catalogue.json").is_file()),
    ROOT / "knowledge" / "huggy-link-catalogue.json",
)
MAX_COMMAND_WORDS = 18
GO = re.compile(r"\b(?:open|visit|take me to|jump to|scroll to|navigate to|go to)\b", re.I)


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s:/._-]+", " ", text.lower())).strip()


def load_catalogue(path: Path = CATALOGUE_PATH) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or set(data) != {"version", "sections", "links"} or data["version"] != 1 or data["sections"] != SECTIONS or not isinstance(data["links"], list) or len(data["links"]) != 16:
        raise ValueError("invalid Huggy catalogue schema")
    ids, urls, aliases = set(), set(), set()
    for link in data["links"]:
        if not isinstance(link, dict) or set(link) != {"id", "label", "url", "aliases"}:
            raise ValueError("invalid catalogue link schema")
        if not all(isinstance(link[key], str) and link[key] for key in ("id", "label", "url")) or not isinstance(link["aliases"], list):
            raise ValueError("invalid catalogue link values")
        parsed = urlsplit(link["url"])
        if (link["id"] in ids or link["url"] in urls or parsed.scheme != "https" or
                not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or
                any(char.isspace() or ord(char) < 32 or char == "\\" for char in link["url"])):
            raise ValueError("duplicate or unsafe catalogue link")
        ids.add(link["id"]); urls.add(link["url"])
        for alias in link["aliases"]:
            if not isinstance(alias, str):
                raise ValueError("invalid catalogue alias")
            key = normalize_text(alias)
            if not key or key in aliases:
                raise ValueError("duplicate catalogue alias")
            aliases.add(key)
    return data


def classify_link_intent(message: str) -> Literal["go", "info"]:
    if len(normalize_text(message).split()) > MAX_COMMAND_WORDS:
        return "info"
    if re.search(r"\b(?:what|which|where|how|explain|describe|tell me)\b", message, re.I):
        return "info"
    if re.search(r"\b(?:don['’]t|do not|never|no need to)\b", message, re.I) and GO.search(message):
        return "info"
    return "go" if GO.search(message) else "info"


def _url_tokens(message: str) -> list[str]:
    return re.findall(r"https?://\S+", message)


def _without_url_tokens(message: str, tokens: list[str]) -> str:
    cleaned = message
    for token in tokens:
        cleaned = cleaned.replace(token, " ", 1)
    return cleaned


def _targets(message: str, catalogue: dict) -> list[tuple[str, str]]:
    tokens = _url_tokens(message)
    cleaned = _without_url_tokens(message, tokens)
    text = normalize_text(cleaned)
    matches = [(s, f"/navigate {s}") for s in catalogue["sections"] if re.search(rf"\b{re.escape(s)}\b", text)]
    found = []
    for link in catalogue["links"]:
        if any(re.search(rf"\b{re.escape(normalize_text(alias))}\b", text) for alias in link["aliases"]):
            found.append((link["id"], f"/open-link {link['url']}"))
        if link["url"] in tokens:
            found.append((link["id"], f"/open-link {link['url']}"))
    unique = {target: command for target, command in matches + found}
    return list(unique.items())


def match_frontend_command(message: str) -> str | None:
    if len(normalize_text(message).split()) > MAX_COMMAND_WORDS:
        return None
    catalogue = load_catalogue()
    tokens = _url_tokens(message)
    urls = {item["url"] for item in catalogue["links"]}
    if any(token not in urls for token in tokens) or len(set(tokens)) > 1:
        return None
    text = normalize_text(_without_url_tokens(message, tokens))
    negated = re.search(r"\b(?:don['’]t|do not|never|no need to)\b", message, re.I) and GO.search(message)
    article_intent = bool(re.search(r"\b(?:article|blog post)\b", message, re.I))
    section_matches = [] if article_intent else [section for section, aliases in SECTION_ALIASES.items()
                       if section in catalogue["sections"] and any(
                           re.search(rf"\b(?:show me|can i see|open|visit|take me to|jump to|scroll to|navigate to|go to)\b.*\b{re.escape(normalize_text(alias))}\b", text)
                           for alias in aliases
                       )]
    mixed = re.search(r"\b(?:what|which|where|how|explain|describe|tell me)\b", message, re.I)
    info_phrase = bool(re.search(r"\bshow me his projects\b", message, re.I))
    targets = _targets(message, catalogue)
    external = [(target, command) for target, command in targets if command.startswith("/open-link ")]
    if negated or (section_matches and external):
        return None
    if len(section_matches) == 1 and not mixed and not info_phrase and not re.search(r"\b(?:and|also)\b", text):
        return f"/navigate {section_matches[0]}"
    if classify_link_intent(message) != "go":
        return None
    if article_intent:
        article_targets = [(target, command) for target, command in external if target.startswith("article-")]
        named_articles = [item for item in catalogue["links"] if item["id"].startswith("article-") and any(
            re.search(rf"\b{re.escape(normalize_text(alias))}\b", text) for alias in item["aliases"]
        )]
        if len(named_articles) == 1:
            other_targets = [target for target, _command in external if target != named_articles[0]["id"]]
            medium_separate = bool(other_targets and other_targets == ["medium"] and re.search(r"\bmedium\b.*\b(?:and|also)\b", text))
            if (other_targets and other_targets != ["medium"]) or medium_separate:
                return None
            return f"/open-link {named_articles[0]['url']}"
        return article_targets[0][1] if len(article_targets) == 1 and len(external) == 1 else None
    return external[0][1] if len(external) == 1 else None


def validate_frontend_command(reply: str, catalogue: dict | None = None) -> str | None:
    catalogue = catalogue or load_catalogue()
    if reply != reply.strip() or len(reply.split()) > MAX_COMMAND_WORDS:
        return None
    if re.fullmatch(r"/navigate (about|articles|projects|experience|skills|education)", reply):
        return reply if reply.split()[1] in catalogue["sections"] else None
    match = re.fullmatch(r"/open-link (https://\S+)", reply)
    if match and match[1] in {x["url"] for x in catalogue["links"]}:
        return reply
    return None


def requires_article_clarification(message: str, catalogue: dict | None = None) -> bool:
    catalogue = catalogue or load_catalogue()
    return (
        classify_link_intent(message) == "go"
        and bool(re.search(r"\b(?:article|blog post)\b", message, re.I))
        and match_frontend_command(message) is None
    )


def informational_link_reply(message: str, catalogue: dict | None = None) -> str | None:
    catalogue = catalogue or load_catalogue()
    text = normalize_text(message)
    found = [link for link in catalogue["links"] if any(
        re.search(rf"\b{re.escape(normalize_text(alias))}\b", text) for alias in link["aliases"]
    )]
    if re.search(r"\b(?:article|blog post)\b", message, re.I):
        found = [link for link in found if link["id"].startswith("article-")]
    if len(found) == 1:
        link = found[0]
        return f"Here you go: [{link['label']}]({link['url']})"
    return None


def catalogue_prompt_block(catalogue: dict | None = None, *, include_wattpad: bool = True) -> str:
    catalogue = catalogue or load_catalogue()
    destinations = [f"/navigate {s}" for s in catalogue["sections"]]
    destinations.extend(f"/open-link {x['url']}" for x in catalogue["links"] if include_wattpad or x["id"] != "wattpad")
    return "Approved exact commands: " + "; ".join(destinations) + ". External links require explicit open/visit/take me to/go to intent; information-only questions never open a tab. In-page section requests may use 'show me'. Use Markdown links only to exact listed URLs."


def sanitize_response_links(reply: str, catalogue: dict | None = None) -> str:
    catalogue = catalogue or load_catalogue()
    by_url = {x["url"] for x in catalogue["links"]}
    by_alias = {x["url"]: x["label"] for x in catalogue["links"]}
    def markdown(m: re.Match) -> str:
        label, url = m.group(1), m.group(2)
        return f"[{label}]({url})" if url in by_url and not re.search(r"[\[\]<>\r\n]", label) else html.escape(m.group(0))
    reply = re.sub(r"\[([^\]]+)\]\(([^)]*)\)", markdown, reply)
    def bare(m: re.Match) -> str:
        raw = m.group(0)
        if raw in by_url:
            return raw
        url = raw.rstrip(".,;:!?)]}")
        return html.escape(url) + html.escape(raw[len(url):])
    return re.sub(r"https?://[^\s<>\"']+", bare, reply)
