/**
 * What a typed answer to a yes/no question means. An empty line takes the default, `y` or `yes`
 * (any case) is yes, and anything else is no, so that a stray command typed into the question
 * never counts as agreement, even when yes is the default.
 */
export function parseAnswer(line: string, defaultYes: boolean): boolean {
  const answer = line.trim();
  if (answer === "") return defaultYes;
  return /^y(es)?$/i.test(answer);
}

/** The hint shown in the prompt: the default answer is capitalised. */
export function answerHint(defaultYes: boolean): string {
  return defaultYes ? "(Y/n)" : "(y/N)";
}
