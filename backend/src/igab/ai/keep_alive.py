"""How long Ollama keeps a model loaded after a request.

Ollama unloads a model five minutes after its last request unless a request
says otherwise, so a question asked after a pause waited for the whole model
to load again. Every request now carries `keep_alive` from this setting.

`shared/ai_keep_alive.json` holds the same choices for the frontend's labels,
and both test suites check against it.
"""

SETTING = "ai_keep_alive"

#: Ollama durations, shortest first. "-1" is "until Ollama restarts", and
#: "ollama" sends nothing, so the server's own OLLAMA_KEEP_ALIVE decides.
CHOICES: tuple[str, ...] = ("5m", "30m", "1h", "-1", "ollama")

DEFAULT = "30m"

_FOREVER = "-1"
_OLLAMAS_OWN = "ollama"


def request_value(setting: str | None) -> str | int | None:
    """What to send as `keep_alive` for a stored setting.

    Ollama reads a string as a Go duration, and "-1" has no unit, so forever
    goes as the number -1. A value outside the choices (one written before
    validation, or by hand) is sent as the default rather than refused by
    Ollama on every request. None means send nothing: a server run with its
    own OLLAMA_KEEP_ALIVE keeps that.
    """
    value = setting if setting in CHOICES else DEFAULT
    if value == _OLLAMAS_OWN:
        return None
    return -1 if value == _FOREVER else value
