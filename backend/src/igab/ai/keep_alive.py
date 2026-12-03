"""How long Ollama keeps a model loaded after a request.

Ollama unloads a model five minutes after its last request unless a request
says otherwise, so a question asked after a pause waited for the whole model
to load again. Every request now carries `keep_alive` from this setting.

`shared/ai_keep_alive.json` holds the same choices for the frontend's labels,
and both test suites check against it.
"""

SETTING = "ai_keep_alive"

#: Ollama durations, shortest first. "-1" is "until Ollama restarts".
CHOICES: tuple[str, ...] = ("5m", "30m", "1h", "-1")

DEFAULT = "30m"

_FOREVER = "-1"


def request_value(setting: str | None) -> str | int:
    """What to send as `keep_alive` for a stored setting.

    Ollama reads a string as a Go duration, and "-1" has no unit, so forever
    goes as the number -1. A value outside the choices (one written before
    validation, or by hand) is sent as the default rather than refused by
    Ollama on every request.
    """
    value = setting if setting in CHOICES else DEFAULT
    return -1 if value == _FOREVER else value
