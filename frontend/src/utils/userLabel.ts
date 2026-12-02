/**
 * What an account is called: its display name, or its email until it has one.
 *
 * The app's label for a person wherever one is listed or addressed — the
 * Users panel, sharing, "signed in as". The change history uses the same rule
 * on the server (`change_log_repo.list_for_budget`). It was written inline in
 * nine places before this.
 *
 * The chat names people differently, on purpose (`person_name` in
 * `ai/people.py`): there the fallback is only the part of the email before
 * the @, because the name is spoken to a model and matched against envelope
 * names. The two agree whenever a display name is set.
 */
export function userLabel(user: { display_name: string | null; email: string }): string {
  return user.display_name || user.email
}
