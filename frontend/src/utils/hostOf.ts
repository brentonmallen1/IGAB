/** The site a link is on, for a caption: its host name, or the link as given
 *  when it cannot be read as one. One copy for every caption that names a
 *  site — a page reading, a wish proposed in the chat. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}
