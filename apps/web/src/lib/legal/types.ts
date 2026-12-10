// The shape of a legal document on /legal. A document is a list of numbered articles; every article
// is a list of numbered clauses. The page numbers them ("3.2"), so the text itself carries no numbers
// except where one article refers to another.

/** One clause: a sentence or two, optionally followed by a lettered list or a table. */
export type Clause =
  | string
  | { text: string; items: string[] }
  | { text: string; table: { head: string[]; rows: string[][] } };

export type Article = { title: string; clauses: Clause[] };

export type LegalText = {
  /** The document's own name, as the other documents refer to it. */
  title: string;
  /** One or two sentences for the overview page and under the title: what this document arranges. */
  summary: string;
  /** Shown above the first article, unnumbered. */
  preamble?: string[];
  articles: Article[];
};

/** The two languages the documents are written in. Every other site language reads the English text. */
export type LegalLanguage = "nl" | "en";
