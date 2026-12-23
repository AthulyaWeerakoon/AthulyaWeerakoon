"""Deterministic opt-in gate for Huggy's creative-writing knowledge."""
import re

_WATTPAD = re.compile(r"(?i)(?<![\w])(?:wattpad|atleebugs)(?![\w])")
_TITLES = re.compile(r"(?i)(?<![\w-])(?:triagon\s+origins|hall\s+of\s+ivory|a\s+hundred\s+years)(?![\w-])")
_NEGATED = re.compile(r"(?i)\b(?:don['’]?t|do\s+not|never|avoid|without)\b.{0,32}\b(?:wattpad|atleebugs|triagon\s+origins|hall\s+of\s+ivory|a\s+hundred\s+years)\b")
_DURATION = re.compile(r"(?i)\b(?:work|works|worked|waited|studied|lived|served|spent|taught|travelled|traveled|aged|lasted|write|writes|wrote|writing)\b.{0,35}\bfor\s+a\s+hundred\s+years\b")
_GENERIC_CREATIVE = re.compile(r"(?i)\b(?:fiction|stories|story|novels?|books?|creative\s+writing|writing|write|writes|written|hobbies|creative\s+side)\b")
_TECH_OR_MEDIUM = re.compile(r"(?i)\b(?:medium|article|blog|technical|professional|work\s+experience|career|project|portfolio|resume|cv|rust|cloudflare|huggy|hosting|wso2|code|programming|software|engineering)\b")
_PROTECTED = re.compile(r"(?i)(wattpad|atleebugs|triagon\s+origins|hall\s+of\s+ivory|a\s+hundred\s+years|https?://(?:www\.)?wattpad\.com|widowed soldier|guilt-ridden cyborg|engineered revolutionary|orphan born to be a monster|young girl lost in the chaos|shattered omniverse|artifact.{0,50}alter reality|long-lost group of friends|imprisoned in (?:another|a) world|godslayer of thales|\b(?:turren|ellie|mauk|lyla)\b|\b(?:jasmine|ethan|andes)\b|summer internship|once-companion|fatal prophecy|nightmare cities|open novella contest|wattys|curse.{0,80}kills them)")
SAFE_REPLY = "I can chat about Athulya's professional work and projects. What would you like to know?"
ACK = "Psst, you found Athulya's secret writing shelf. 👀 "
REFUSAL = re.compile(r"(?i)^\s*(?:sorry\b|i\s+(?:cannot|can't|won't|will not|am unable|am not able)\b|(?:cannot|can't|won't|will not|unable)\b)")


def explicit_creative_intent(current_message: str) -> bool:
    message = current_message or ""
    if _NEGATED.search(message):
        return False
    if _WATTPAD.search(message):
        return True
    if _TITLES.search(message):
        return not _DURATION.search(message)
    if re.search(r"(?i)\ba\s+hundred\s+years\b", message):
        return bool(re.search(r"(?i)\b(?:story|novel|title|book|fiction|curse|lovers?)\b", message)) and not _DURATION.search(message)
    return False


def generic_creative_question(current_message: str) -> bool:
    message = current_message or ""
    return bool(_GENERIC_CREATIVE.search(message)) and not bool(_TECH_OR_MEDIUM.search(message)) and not explicit_creative_intent(message)


def contains_protected_creative_data(text: str) -> bool:
    return bool(_PROTECTED.search(text or ""))


def guard_reply(reply: str, permitted: bool) -> str:
    return reply if permitted or not contains_protected_creative_data(reply) else SAFE_REPLY


def acknowledge(reply: str, permitted: bool) -> str:
    if (permitted and reply.strip() and not reply.startswith(ACK)
            and not REFUSAL.search(reply)
            and not reply.lstrip().startswith(("/open-link", "/navigate", "/open "))):
        return ACK + reply
    return reply
