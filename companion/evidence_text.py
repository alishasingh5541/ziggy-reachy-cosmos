"""CPU-only evidence presentation. No inference, routing or fabricated observations."""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
import re

from visual_history import search_text


def explicit_object_query(question):
    """Reuse an explicit subject; ambiguous follow-ups still use the model.

    This is a query optimization AFTER model routing, not an intent router.
    Preserve the entire question, including time qualifiers and object attributes.
    """
    words = set(re.findall(r'\w+', search_text(question)))
    if words & {'phone', 'key', 'glass', 'wallet', 'umbrella', 'pillow', 'hat'}:
        return question
    return None


def time_label(timestamp, zone='UTC', now=None, seconds=False):
    tz = ZoneInfo(zone)
    current = datetime.fromtimestamp(now, tz) if now is not None else datetime.now(tz)
    seen = datetime.fromtimestamp(timestamp, tz)
    days = (current.date() - seen.date()).days
    day = 'today' if days == 0 else 'yesterday' if days == 1 else seen.strftime('%b %d')
    clock = seen.strftime('%I:%M:%S %p' if seconds else '%I:%M %p').lstrip('0')
    return f'{day} at {clock} {seen.tzname()}'


def spoken_cleanup(text, zone='UTC', now=None):
    """Format accidental machine timestamps before display AND speech, no extra pass."""
    def replace(match):
        try:
            stamp = datetime.fromisoformat(match[0].replace('Z', '+00:00'))
            if stamp.tzinfo is None:
                stamp = stamp.replace(tzinfo=timezone.utc)
            return time_label(stamp.timestamp(), zone, now)
        except (ValueError, OverflowError):
            return 'an unavailable time'
    text = re.sub(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?', replace, text)
    text=text.replace('**', '').replace('`', '').strip()
    return re.sub(r'\b(?:at|on) (today|yesterday) at\b', r'\1 at', text, flags=re.I)
