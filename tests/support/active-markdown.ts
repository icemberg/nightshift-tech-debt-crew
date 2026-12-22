/** The one link code writes itself: to the issue in SonarQube. */
const ISSUE_LINK = /\[[\w-]+\]\(https?:\/\/[^\s)]+\/project\/issues\?[^\s)]+\)/g;
const CODE_SPAN = /`[^`]*`/g;
const ACTIVE = /@|<(?!!-- nightshift-handover)|:\/\/|www\.|#\d|(?<!\\)\[(?!truncated\])/gi;

/** What GitHub would act on in a text of the crew: mentions, links, images, HTML and references. */
export function activeMarkdown(text: string): readonly string[] {
  const shown = text.replaceAll(ISSUE_LINK, '').replaceAll(CODE_SPAN, '');
  return shown.match(ACTIVE) ?? [];
}
