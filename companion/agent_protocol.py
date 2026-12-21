"""Typed model routing and answer validation. Control output is never speech."""
import re
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator


class ProtocolError(ValueError):
    pass


class RouteDecision(BaseModel):
    model_config = ConfigDict(extra='forbid')
    action: Literal['answer','current','history','compare']
    query: str | None = Field(default=None, min_length=1, max_length=1000)
    start: float | None = Field(default=None, ge=0, le=4102444800, allow_inf_nan=False)
    end: float | None = Field(default=None, ge=0, le=4102444800, allow_inf_nan=False)
    detail: Literal['normal','text'] = 'normal'

    @model_validator(mode='after')
    def allowed_arguments(self):
        if self.action in {'history','compare'}:
            if self.query is not None and not self.query.strip():
                raise ValueError('History query must not be blank')
            if self.start is not None and self.end is not None and self.start > self.end:
                raise ValueError('History range is reversed')
        elif self.query is not None or self.start is not None or self.end is not None:
            raise ValueError('Search arguments apply only to history')
        if self.action not in {'current','compare'} and self.detail != 'normal':
            raise ValueError('Image detail applies only to the camera')
        return self



CONTROL_LINE = re.compile(r'^\s*(?:\*\*|__|`|\[)?(ANSWER|CURRENT|HISTORY)\s*:?(?:\*\*|__|`|\])?\s*:?\.?\s*$',re.M)
DEFERRED = re.compile(r"\b(?:let me (?:check|look|see|search)|i(?:'ll| will| am|'m) (?:check|look|search|review)|i (?:need|would need) to (?:check|look|review))\b",re.I)


def clean_history_text(text):
    """Remove old wire labels from assistant history, preserving factual prose."""
    return CONTROL_LINE.sub('',text).strip() or '(No previous spoken answer)'


def review_answer(raw):
    """Validate a COMPLETE reply before publishing it or allowing TTS.

    Return an explicit late camera request separately; never publish its preamble.
    This is model-output validation, not keyword routing of user questions.
    """
    text=raw.strip()
    text=re.sub(r'^(?:\*\*)?ANSWER(?::(?:\*\*)?|(?:\*\*)?:)?[ \t]*(?:\r?\n|[ \t]+)','',text,count=1)
    controls=list(CONTROL_LINE.finditer(text))
    if controls:
        if len(controls)==1 and controls[0][1]=='CURRENT' and not text[controls[0].end():].strip():
            return '', 'current', False
        raise ProtocolError('Action syntax appeared in an answer')
    if re.search(r'"action"\s*:\s*"(?:answer|current|history)"|<(?:tool_call|function)',text,re.I):
        raise ProtocolError('Control data appeared in an answer')
    if not text:
        raise ProtocolError('Empty answer')
    return text,None,bool(DEFERRED.search(text))


def unsupported_stability_claim(text):
    # Sampled observations cannot establish that an object NEVER moved.
    if re.search(r'\b(?:remained|stayed) (?:stationary|unchanged)\b.*\b(?:throughout|all|entire)\b|\bi (?:did not|didn.t) see (?:anyone|anybody) move\b',text,re.I):
        return True
    if re.search(r"\b(?:since|from) (?:the )?(?:very )?(?:beginning|start) of (?:the |this )?(?:video|recording|session)\b|\b(?:been|there) all along\b", text, re.I):
        return True
    return bool(re.search(r"\b(?:hasn't|has not|wasn't|was not|hadn't|had not) (?:been )?moved\b|\b(?:never|not been) moved\b|\b(?:no one|nobody) (?:has |had )?moved\b",text,re.I))


def denies_visual_access(text):
    """Detect a capability denial, not an honest statement that an object is unclear."""
    return bool(re.search(r"(?:no (?:image|video|visual)(?: or (?:image|video))?(?: evidence)? (?:was |is |has been )?(?:provided|supplied|available)|(?:do not|don't|cannot|can't) (?:have )?access (?:to )?(?:any |the |a )?(?:video|image|camera)|(?:haven't|have not) (?:received|been (?:given|provided)) (?:an? |any )?(?:image|video))",text,re.I))
