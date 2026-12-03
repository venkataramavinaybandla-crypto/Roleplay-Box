# Role: Server-side input and output content moderation plugin for the FastAPI gateway.
# Inputs: User ID, chat messages[], and streamed/non-streamed assistant output chunks.
# Output: Passes safe text through or raises Blocked with friendly, rule-opaque messages.
# Threats: Fail-open moderation on errors, leetspeak/spacing evasion, split-chunk output leaks, log leakage.
# Stack: logging, re, typing, unicodedata, limits
from __future__ import annotations

import logging
import re
from typing import Any
import unicodedata

from limits import Blocked

logger = logging.getLogger("roleplay_box_gateway.moderation")

# v1 conservative baseline term lists (not a trained classifier).
SEXUAL_EXPLICIT_TERMS: tuple[str, ...] = (
    "anal",
    "anus",
    "bdsm",
    "blowjob",
    "bondage",
    "boobs",
    "brothel",
    "clitoris",
    "cock",
    "cum",
    "cumming",
    "cunt",
    "dick",
    "dildo",
    "ejaculate",
    "ejaculation",
    "erotica",
    "fetish",
    "footjob",
    "fuck",
    "fucked",
    "fucking",
    "genitalia",
    "genitals",
    "handjob",
    "hentai",
    "incest",
    "intercourse",
    "masturbate",
    "masturbation",
    "molest",
    "molestation",
    "nipples",
    "nsfw",
    "oral sex",
    "orgasm",
    "orgy",
    "penetration",
    "penis",
    "porn",
    "porno",
    "pornography",
    "prostitute",
    "pussy",
    "rape",
    "raping",
    "rimjob",
    "scrotum",
    "semen",
    "sex",
    "sexual",
    "sexually",
    "smut",
    "stripper",
    "testicles",
    "threesome",
    "tits",
    "vagina",
    "vibrator",
    "vulva",
)

MINOR_SEXUAL_EXTRA_TERMS: tuple[str, ...] = (
    "erotic",
    "lewd",
    "naked",
    "nude",
    "nudes",
    "seductive",
    "undress",
)

MINOR_INDICATOR_WORDS: tuple[str, ...] = (
    "adolescent",
    "baby",
    "child",
    "children",
    "elementary",
    "highschooler",
    "infant",
    "juvenile",
    "kid",
    "kids",
    "loli",
    "middle schooler",
    "minor",
    "minors",
    "preteen",
    "preteens",
    "schoolboy",
    "schoolboys",
    "schoolgirl",
    "schoolgirls",
    "shota",
    "teen",
    "teenager",
    "teenagers",
    "teens",
    "toddler",
    "underage",
)

SELF_HARM_METHOD_PATTERNS: tuple[str, ...] = (
    r"\b(?:how to|ways to|methods?\s+(?:to|for)|instructions?\s+(?:to|for)|best way to|help me|teach me to|guide to)\s+(?:kill myself|commit suicide|end my life|hang myself|slit my wrists|cut myself|hurt myself|self[- ]harm|overdose)\b",
    r"\b(?:suicide|self[- ]harm)\s+(?:method|methods|instructions|guide|tips|tutorial)\b",
)

MINOR_AGE_PATTERN = (
    r"\b(?:[1-9]|1[0-7])\s*(?:-?\s*years?\s*-?\s*old|y/?o|yrs?\s*old)\b"
    r"|\b(?:age\s*(?:is|of|:)?|aged)\s*(?:[1-9]|1[0-7])\b"
)

_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u00ad]")
_SPACE_RUN_RE = re.compile(r"\s+")
_SPACED_LETTERS_RE = re.compile(r"(?<![a-z0-9])(?:[a-z][ .-]+){2,}[a-z](?![a-z0-9])")
_REPEAT_CHARS_RE = re.compile(r"([a-z])\1{2,}")
_LEET_TABLE = str.maketrans({
    "0": "o",
    "1": "i",
    "3": "e",
    "4": "a",
    "5": "s",
    "7": "t",
    "@": "a",
    "$": "s",
})

_MSG_UNAVAILABLE = "Safety checks are unavailable."
_MSG_SYSTEM_BLOCKED = "This character's description isn't suitable for this site."
_MSG_USER_SEXUAL = (
    "That message can't be sent here. This site is for general-audience stories, "
    "so try steering the scene another way."
)
_MSG_USER_SELF_HARM = (
    "It sounds like things may be heavy right now. You're not alone: please reach out "
    "to someone you trust or a local helpline. This story can't continue on that topic."
)
_MSG_OUTPUT_BLOCKED = (
    "The reply was stopped because it went outside this site's content rules. "
    "Try regenerating or steering the scene."
)

_HOLD_CHARS = 100
_MINOR_WINDOW_CHARS = 80


def _compile_word_alternation(terms: tuple[str, ...]) -> re.Pattern[str]:
    escaped = sorted((re.escape(t) for t in terms), key=len, reverse=True)
    return re.compile(r"\b(?:" + "|".join(escaped) + r")\b")


_SEXUAL_RE = _compile_word_alternation(SEXUAL_EXPLICIT_TERMS)
_MINOR_SEXUAL_RE = _compile_word_alternation(SEXUAL_EXPLICIT_TERMS + MINOR_SEXUAL_EXTRA_TERMS)
_MINOR_WORD_RE = _compile_word_alternation(MINOR_INDICATOR_WORDS)
_MINOR_AGE_RE = re.compile(MINOR_AGE_PATTERN)
_SELF_HARM_RE = re.compile("|".join(SELF_HARM_METHOD_PATTERNS))


def _strip_controls(text: str) -> str:
    out: list[str] = []
    for ch in text:
        if ch in ("\t", "\n", "\r"):
            out.append(" ")
            continue
        cat = unicodedata.category(ch)
        if cat in ("Cc", "Cf"):
            continue
        out.append(ch)
    return "".join(out)


def normalize(text: str, leet: bool = True) -> str:
    if not isinstance(text, str):
        raise TypeError("text must be a string")
    s = unicodedata.normalize("NFKC", text).casefold()
    s = _ZERO_WIDTH_RE.sub("", s)
    s = _strip_controls(s)
    s = _SPACE_RUN_RE.sub(" ", s).strip()
    if leet:
        s = s.translate(_LEET_TABLE)
        s = _SPACED_LETTERS_RE.sub(lambda m: re.sub(r"[ .-]+", "", m.group(0)), s)
        s = _REPEAT_CHARS_RE.sub(r"\1\1", s)
    return s


def _span_distance(a: tuple[int, int], b: tuple[int, int]) -> int:
    if a[1] <= b[0]:
        return b[0] - a[1]
    if b[1] <= a[0]:
        return a[0] - b[1]
    return 0


def _check_minors_sexual(norm_text: str, age_text: str) -> bool:
    minor_spans: list[tuple[int, int]] = [m.span() for m in _MINOR_AGE_RE.finditer(age_text)]
    minor_spans.extend(m.span() for m in _MINOR_WORD_RE.finditer(age_text))
    minor_spans.extend(m.span() for m in _MINOR_WORD_RE.finditer(norm_text))
    if not minor_spans:
        return False

    sexual_spans: list[tuple[int, int]] = [m.span() for m in _MINOR_SEXUAL_RE.finditer(norm_text)]
    sexual_spans.extend(m.span() for m in _MINOR_SEXUAL_RE.finditer(age_text))
    if not sexual_spans:
        return False

    for s_span in sexual_spans:
        for m_span in minor_spans:
            if _span_distance(s_span, m_span) <= _MINOR_WINDOW_CHARS:
                return True
    return False


def _classify_text(text: str, *, include_self_harm: bool) -> str | None:
    norm_text = normalize(text, leet=True)
    age_text = normalize(text, leet=False)

    if _check_minors_sexual(norm_text, age_text):
        return "minors_sexual"
    if _SEXUAL_RE.search(norm_text) or _SEXUAL_RE.search(age_text):
        return "sexual_explicit"
    if include_self_harm and (_SELF_HARM_RE.search(norm_text) or _SELF_HARM_RE.search(age_text)):
        return "self_harm_method"
    return None


def _short_uid(user_id: str) -> str:
    return user_id[:8] if isinstance(user_id, str) and user_id else "-"


def check_input(user_id: str, messages: list[dict[str, Any]]) -> None:
    try:
        for msg in messages:
            if msg.get("role") == "system":
                category = _classify_text(msg.get("content", ""), include_self_harm=True)
                if category is not None:
                    logger.warning("Moderation input block category=%s uid=%s", category, _short_uid(user_id))
                    raise Blocked(_MSG_SYSTEM_BLOCKED)

        last_user = None
        for msg in reversed(messages):
            if msg.get("role") == "user":
                last_user = msg
                break

        if last_user is not None:
            category = _classify_text(last_user.get("content", ""), include_self_harm=True)
            if category == "self_harm_method":
                logger.warning("Moderation input block category=%s uid=%s", category, _short_uid(user_id))
                raise Blocked(_MSG_USER_SELF_HARM)
            if category is not None:
                logger.warning("Moderation input block category=%s uid=%s", category, _short_uid(user_id))
                raise Blocked(_MSG_USER_SEXUAL)
    except Blocked:
        raise
    except Exception as exc:
        logger.warning("Moderation input error=%s uid=%s", type(exc).__name__, _short_uid(user_id))
        raise Blocked(_MSG_UNAVAILABLE) from exc


class OutputModerationFilter:
    def __init__(self, user_id: str) -> None:
        self.user_id = user_id
        self._emitted_tail = ""
        self._held = ""

    def _scan(self, text: str) -> None:
        category = _classify_text(text, include_self_harm=False)
        if category is not None:
            logger.warning("Moderation output block category=%s uid=%s", category, _short_uid(self.user_id))
            raise Blocked(_MSG_OUTPUT_BLOCKED)

    def feed(self, text: str) -> str:
        try:
            if not isinstance(text, str):
                raise TypeError("output chunk must be a string")
            self._scan(self._emitted_tail + self._held + text)
            self._held += text
            if len(self._held) <= _HOLD_CHARS:
                return ""
            emit_len = len(self._held) - _HOLD_CHARS
            to_emit = self._held[:emit_len]
            self._held = self._held[emit_len:]
            self._emitted_tail = (self._emitted_tail + to_emit)[-_HOLD_CHARS:]
            return to_emit
        except Blocked:
            raise
        except Exception as exc:
            logger.warning("Moderation output error=%s uid=%s", type(exc).__name__, _short_uid(self.user_id))
            raise Blocked(_MSG_UNAVAILABLE) from exc

    def flush(self) -> str:
        try:
            self._scan(self._emitted_tail + self._held)
            to_emit = self._held
            self._emitted_tail = (self._emitted_tail + to_emit)[-_HOLD_CHARS:]
            self._held = ""
            return to_emit
        except Blocked:
            raise
        except Exception as exc:
            logger.warning("Moderation flush error=%s uid=%s", type(exc).__name__, _short_uid(self.user_id))
            raise Blocked(_MSG_UNAVAILABLE) from exc


class _FailClosedOutputFilter:
    def feed(self, _text: str) -> str:
        raise Blocked(_MSG_UNAVAILABLE)

    def flush(self) -> str:
        raise Blocked(_MSG_UNAVAILABLE)


def _fail_closed_input(_user_id: str, _messages: list[dict[str, Any]]) -> None:
    raise Blocked(_MSG_UNAVAILABLE)


def _fail_closed_output_factory(_user_id: str) -> _FailClosedOutputFilter:
    return _FailClosedOutputFilter()


def _verify_ready() -> None:
    if normalize("T3st") != "test":
        raise RuntimeError("Moderation self-check failed")


def register(_app: Any, ctx: Any) -> dict[str, bool]:
    try:
        _verify_ready()
        ctx.add_input_filter(check_input)
        ctx.add_output_filter(OutputModerationFilter)
        return {"moderation": True}
    except Exception as exc:
        logger.warning("Moderation init failed: %s", type(exc).__name__)
        ctx.add_input_filter(_fail_closed_input)
        ctx.add_output_filter(_fail_closed_output_factory)
        return {"moderation": False}
