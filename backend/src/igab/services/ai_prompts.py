"""Default prompt templates for AI tasks.

Users can override any of these via app settings (System → AI → Prompts);
only overrides are stored, so deleting the setting row reverts to the default.

Templates use {placeholder} tokens that are substituted with render_prompt().
Substitution is a literal replace of known placeholders — NOT str.format() —
so templates may freely contain JSON braces and user edits can never crash a
call with a stray brace.
"""

# Placeholders available to each task's template. Shown in the settings UI.
PROMPT_PLACEHOLDERS: dict[str, list[str]] = {
    "ai_prompt_receipt_gate": [],
    "ai_prompt_receipt_extract": ["{categories}", "{today}"],
    "ai_prompt_nl_parse": ["{text}", "{categories}", "{today}"],
    "ai_prompt_suggest_category": ["{payee_name}", "{amount}", "{memo}", "{categories}"],
    "ai_prompt_suggest_regex": ["{names}"],
    "ai_prompt_chat_system": ["{today}", "{page_context}"],
    "ai_prompt_coach": ["{name}"],
    # One question per line; # lines are headings. No placeholders.
    "ai_prompt_coach_questions": [],
}

DEFAULT_PROMPTS: dict[str, str] = {
    "ai_prompt_receipt_gate": (
        "Look at this image and decide whether it shows a purchase receipt, "
        "an invoice, or a bill — a document listing items or services and an "
        "amount paid or owed.\n\n"
        "Return ONLY a JSON object: "
        '{"is_receipt": true or false, "rotate_clockwise": 0}\n\n'
        "rotate_clockwise is how many degrees (0, 90, 180 or 270) the image must be"
        " turned clockwise so its printed text reads upright, left to right. 0 when"
        " it already does.\n\n"
        "Photos of people, pets, scenery, screenshots of apps, memes, or any "
        "other non-financial document are NOT receipts."
    ),
    "ai_prompt_receipt_extract": (
        "You are given a photo of a purchase receipt. Extract the transaction data.\n"
        "Today's date is {today}.\n\n"
        "Budget categories, listed as name (group):\n{categories}\n\n"
        "Choosing categories:\n"
        "- Match on the category NAME first — the name says what the category is for.\n"
        "- The (group) is where the category sits in the budget — organizational context"
        " such as payment timing, an area of the budget, or a person's name. It does NOT"
        " narrow the category's meaning: 'Tech (House Projects)' still covers technology"
        " purchases in general.\n"
        "- Use the group only as a tie-breaker between competing candidates.\n"
        "- A category named after a person usually holds that person's personal spending —"
        " a matching name on the receipt (buyer or addressee) is a strong hint.\n"
        "- Prefer a reasonable category over null; use null only when nothing plausibly"
        " fits.\n"
        "- Use category names exactly as they appear in the list. Never invent"
        " categories.\n\n"
        "Return ONLY a JSON object with exactly these fields:\n"
        "{\n"
        '  "payee": "merchant name, cleaned up (e.g. \'Whole Foods\', not'
        " 'WHOLEFDS MKT 10847'), or null if unreadable\",\n"
        '  "total": 0.00,\n'
        '  "tender_amount": 0.00,\n'
        '  "date": "YYYY-MM-DD or null if not visible",\n'
        '  "category": "the single best-matching category NAME from the list, or null",\n'
        '  "reason": "one short sentence: why this category, mentioning the runner-up'
        ' if it was close",\n'
        '  "confidence": 0.0,\n'
        '  "memo": "a short reminder of what was bought, a few words or up to three'
        " items (e.g. 'Nova handheld + accessories') — never an exhaustive list; null"
        ' if the payee name already says it",\n'
        '  "card_last4": "the last four digits of the card that paid, as printed'
        " (e.g. '4417' from 'VISA ****4417'), or null for cash or when no card"
        ' number is shown",\n'
        '  "line_items": [{"description": "item as printed", "amount": 0.00,'
        ' "category": "best category NAME or null"}],\n'
        '  "suggested_split": [{"category": "category NAME", "amount": 0.00}]\n'
        "}\n\n"
        "Rules:\n"
        "- total is the grand total actually paid, after tax and discounts.\n"
        "- tender_amount is the amount on the card payment line (APPROVED / AMOUNT),"
        " or null when none is printed.\n"
        "- suggested_split: group the line items by category and distribute tax"
        " proportionally so the split amounts sum exactly to total. If everything"
        " belongs to one category, return an empty array.\n"
        "- Shipping, delivery, handling, and similar order-level fees are never"
        " their own split entry: distribute them across the item categories"
        " proportionally, exactly like tax — unless the receipt is solely a"
        " shipping or postage charge.\n"
        "- confidence is your overall confidence in payee+total+date, from 0 to 1.\n"
        "- Amounts are positive numbers; a discount or coupon line item is negative."
        " Output only the JSON object."
    ),
    "ai_prompt_nl_parse": (
        "Parse this natural-language description of a financial transaction into JSON.\n"
        "Today's date is {today}.\n\n"
        "Description: {text}\n\n"
        "Budget categories, listed as name (group):\n{categories}\n\n"
        "Choosing a category: match on the category NAME first — the (group) is"
        " organizational context (payment timing, budget area, or a person's name),"
        " not a restriction on the category's meaning; use it only as a tie-breaker"
        " between competing candidates.\n\n"
        "Return ONLY a JSON object with exactly these fields:\n"
        "{\n"
        '  "payee": "merchant/person name or null",\n'
        '  "amount": 0.00,\n'
        '  "direction": "outflow or inflow (outflow = money spent, the usual case)",\n'
        '  "date": "YYYY-MM-DD — resolve relative dates like \'yesterday\' against'
        " today's date; use today when unstated\",\n"
        '  "category": "the single best-matching category NAME from the list, or null",\n'
        '  "memo": "leftover detail worth keeping, else null",\n'
        '  "confidence": 0.0\n'
        "}\n\n"
        "Rules:\n"
        "- amount is a positive number.\n"
        "- Use category names exactly as they appear in the list. Never invent categories.\n"
        "- Output only the JSON object."
    ),
    "ai_prompt_suggest_category": (
        "Transaction: payee='{payee_name}', amount={amount}, memo='{memo}'\n\n"
        "Budget categories, listed as name (group):\n{categories}\n\n"
        "Return ONLY a JSON object:\n"
        '{"category": "the single best-matching category NAME from the list, or null",'
        ' "confidence": 0.0}\n'
        "Match on the category NAME first — the (group) is organizational context, not"
        " a restriction on meaning; use it only as a tie-breaker between candidates.\n"
        "Use category names exactly as they appear in the list. Never invent categories."
    ),
    "ai_prompt_suggest_regex": (
        "These raw bank payee names all belong to the same real-world payee:\n"
        "{names}\n\n"
        "Write up to THREE Python-compatible regular expressions, ordered from most"
        " specific to most general, that each match every name above and future"
        " variants of the same payee. Banks append changing store numbers, reference"
        " codes, and dates — end each pattern before that noise rather than matching"
        " it with \\d+. The most general pattern should be the shortest stem that"
        " still identifies this payee and no other merchant, anchored with ^ when the"
        " stem starts the name.\n"
        "Rules:\n"
        "- Each will be used with a case-insensitive, unanchored search; add ^ or $"
        " only when they make the pattern safer.\n"
        "- Copy the text the names share literally, spaces included. Stand in for"
        " each token that changes between names (a date, a reference code, a"
        " person's name) with \\S+ or \\d+, keeping the spaces around it — never"
        " a character class with a length.\n"
        "- Keep them simple: escaped literal text, '.*', '\\d+', '\\S+'. No"
        " lookarounds, no named groups, no inline flags.\n"
        "- Escape regex metacharacters that appear literally in the names"
        " (* . ( ) [ ] etc).\n"
        "- Check each pattern against every name above before answering; every"
        " pattern must match every name.\n\n"
        'Return ONLY a JSON object: {"patterns": ["most specific", "...", "most general"]}'
    ),
}


def render_prompt(template: str, values: dict[str, str]) -> str:
    """Substitute {key} placeholders by literal replacement.

    Unknown placeholders in the template are left as-is rather than raising,
    so a user-edited template can never break an AI call.
    """
    out = template
    for key, value in values.items():
        out = out.replace("{" + key + "}", value)
    return out


# Appended rather than inlined above: the chat prompt is long, and it is the
# one prompt whose text is a behaviour contract rather than an instruction for
# a single extraction.
from igab.ai.prompts import CHAT_SYSTEM_PROMPT  # noqa: E402

DEFAULT_PROMPTS["ai_prompt_chat_system"] = CHAT_SYSTEM_PROMPT

# The coach's opening and its questions, edited in System → AI → Financial
# coach. What keeps it honest is appended in code (`ai/coach.py`).
from igab.ai.coach import COACH_INTRO, default_questions  # noqa: E402

DEFAULT_PROMPTS["ai_prompt_coach"] = COACH_INTRO
DEFAULT_PROMPTS["ai_prompt_coach_questions"] = default_questions()
