"""Who the chat is talking to, in words the model can use.

A household shares one budget and one chat log, so "can I afford this" and "my
fun money" mean different things depending on who typed them. Sign-in already
says who that is; this turns it into a paragraph of the prompt.

Two deliberate limits:

- **Only the person asking is named by default.** Someone else in the
  household is named when the message mentions them, or when they have written
  in this chat. A roster on every message would invite the model to bring
  people into answers nobody asked about.
- **Whose envelope is whose is read from its name, or its group's.** There is
  no owner column; "Sam's Fun Money" is Sam's because it says so, and so is
  everything in a group called "Sam". An envelope with no name on either is
  the household's, and the prompt says not to guess further.

Pure: names and text in, text out.
"""

import re


def person_name(display_name: str | None, email: str) -> str:
    """What to call someone: their display name, or failing that the part of
    their email before the @. Never the whole address — it is going into a
    prompt, and into a label beside a message.

    **Deliberately not the app's other label for a person**, which is the
    display name falling back to the *whole* email: the change history
    (`change_log_repo.list_for_budget`) and the client's `userLabel`. Those
    identify an account to someone administering it; this is a name to be
    spoken, and matched against envelope names. The two agree whenever a
    display name is set, and differ only in how much of the address stands in
    for a missing one — `test_ai_people.py` pins that bound.
    """
    return (display_name or "").strip() or email.split("@", 1)[0]


def _first(name: str) -> str:
    return name.split()[0]


def mentioned(message: str, names: list[str]) -> list[str]:
    """The names that appear in a message, as whole words, in any case.

    A first name is enough: "can Sam afford this" names Sam Rivera. Whole
    words only, so "Al" is not found inside "also".
    """
    text = message.casefold()
    found = []
    for name in names:
        for form in {name.casefold(), _first(name).casefold()}:
            if re.search(rf"(?<!\w){re.escape(form)}(?!\w)", text):
                found.append(name)
                break
    return found


def owns(person: str, envelope: str, group: str) -> bool:
    """Whether an envelope is this person's own: their name is in its name or
    in its group's.

    Decided here, in code, and handed to the model as a list (see
    `ai/snapshot.py`). Left to a small model to work out from the rule alone,
    "my envelopes" came back as the whole budget two times in three.
    """
    return bool(mentioned(f"{envelope} / {group}", [person]))


def render_people(asker: str, others: list[str], *, labelled: bool = False) -> str:
    """The paragraph appended to the system prompt.

    ``others`` are the people to name besides the asker. ``labelled`` says
    earlier questions in this chat carry their writer's name, which is the
    case once more than one person has written in it.
    """
    lines = [
        f'The person asking is {asker}. "I", "me" and "my" mean {asker}.',
        f'{asker}\'s own envelopes are only the ones with "{_first(asker)}" in the '
        "envelope's name or in the name of the group it sits in.",
        # Spelled out because a small model, asked for "my envelopes", listed
        # the whole budget: everything unnamed, and a group named for someone
        # else it had not been told was a person.
        f"Every other envelope is not {asker}'s own. If it or its group "
        "carries another person's name it is that person's; otherwise it is "
        f"shared by the household. Never count either kind as {asker}'s own, "
        "and do not guess an owner for a shared one.",
    ]
    if others:
        lines.append(
            "Also in this household: "
            + ", ".join(others)
            + ". Their own envelopes are found the same way, by their names."
        )
    if labelled:
        lines.append(
            "More than one person has written in this conversation. Each "
            "earlier question starts with the name of whoever asked it."
        )
    return "\n".join(lines)
