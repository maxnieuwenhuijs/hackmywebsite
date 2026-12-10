import type { LegalText } from "./types";

// The English text of disclaimer.nl.ts, article by article. Change one and change the other.
export const disclaimerEn: LegalText = {
  title: "Disclaimer",
  summary:
    "What the information on this website, the examples and the sample report are and are not meant for. For customers the general terms and conditions apply as well.",
  articles: [
    {
      title: "Information on this website",
      clauses: [
        "Nerd B.V. (hereafter: Nerd) compiles the information on hackmywebsite.ai with care. Even so, information may be incomplete, out of date or incorrect. No rights can be derived from the content of the website.",
        "The information is general in nature. It is not advice about the security of a particular website and not legal advice.",
        "Prices and descriptions of packages on the website may change. A test is governed by the price and the description shown when ordering.",
      ],
    },
    {
      title: "Examples and the sample report",
      clauses: [
        "The sample report, the animations and the other examples on the website show how the service works. The sample report comes from a test of a test application of Nerd's own, with synthetic data.",
        "What a test of another website yields depends on that website. The examples are not a promise about the result, the duration or the extent of a test.",
      ],
    },
    {
      title: "No guarantee of security",
      clauses: [
        "A security test is a snapshot and is not guaranteed to find every vulnerability. That a test finds nothing does not mean a website is secure.",
        "A report by hackmywebsite.ai is not a certificate and not a statement that a website complies with a law or standard.",
      ],
    },
    {
      title: "Websites and services of others",
      clauses: [
        "The website may refer to websites and services of others. Nerd has no influence over them and is not responsible for their content, availability or handling of data.",
      ],
    },
    {
      title: "Intellectual property",
      clauses: [
        "The texts, the design, the logo, the images and the software of the website belong to Nerd or its licensors. Copying or reuse is allowed only with Nerd's prior permission, except in so far as the law allows it.",
      ],
    },
    {
      title: "Liability",
      clauses: [
        "Nerd is not liable for damage through the use of the website or through reliance on the information on it, except in case of intent or wilful recklessness of Nerd.",
        "For customers the general terms and conditions, the testing authorisation, the acceptable use policy and the data processing agreement apply. They take precedence over this disclaimer.",
      ],
    },
    {
      title: "Applicable law",
      clauses: ["Dutch law applies to the use of this website."],
    },
  ],
};
