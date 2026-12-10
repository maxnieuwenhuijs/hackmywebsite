import type { LegalText } from "./types";

// The English text of acceptable-use.nl.ts, article by article. Change one and change the other.
export const acceptableUseEn: LegalText = {
  title: "Acceptable use policy",
  summary:
    "What you may and may not do with hackmywebsite.ai. In short: you only have tested what is yours or what you have permission for, and you do not use the service and the results to harm others.",
  preamble: [
    "This acceptable use policy is part of the Agreement. Capitalised terms have the meaning the General terms and conditions give them.",
  ],
  articles: [
    {
      title: "Only test what you may have tested",
      clauses: [
        "The Customer has a Target Website tested only if the Customer is its owner or rightful holder, or holds a written authorisation from the owner or rightful holder.",
        {
          text: "The Customer obtains the proof of control over a domain in an honest way. It is forbidden to:",
          items: [
            "place a DNS record, file or meta tag on a domain or website the Customer should not control, for example through a vulnerability, a taken-over account or an upload or comment function;",
            "use a code from a mailbox the Customer is not entitled to access;",
            "upload an authorisation that is false, that has been altered, or that was signed by someone who is not entitled to sign it;",
            "mislead Nerd in any other way about who the Customer is or what the Customer is entitled to do.",
          ],
        },
        "The Customer does not let a domain name point to someone else's system during a Test, and does not pass test traffic on to systems of others.",
        "Nerd refuses certain targets, such as websites of government and armed forces, addresses on shared platforms of which the Customer only rents a part, and addresses in shielded networks. The Customer does not try to get around such a refusal. Whoever wants a special target tested contacts Nerd first.",
        "If the Target Website runs on infrastructure the Customer shares with others, the Customer has it tested only if the operator of that infrastructure allows it.",
      ],
    },
    {
      title: "No abuse of the Service",
      clauses: [
        {
          text: "The Customer does not use the Service to:",
          items: [
            "attack, disrupt or reconnoitre a website or system of someone else;",
            "find weak spots at a competitor, an opposing party or another third party;",
            "prepare, commit or conceal a criminal offence;",
            "harass or intimidate anyone.",
          ],
        },
        {
          text: "The Customer leaves the Service itself alone. It is forbidden to:",
          items: [
            "get around limits, blocks or other measures of Nerd, for example with additional accounts;",
            "seek access to data of other customers or to systems of Nerd the Customer has not been given access to;",
            "mislead or manipulate the Agents, for example with text on the Target Website that is meant to change their instructions;",
            "overload the Portal or query it in an automated way it is not meant for.",
          ],
        },
        "The Service is meant for business use. The Customer does not use the Service as a consumer.",
      ],
    },
    {
      title: "Use of the results",
      clauses: [
        "The Customer uses the Report and the findings to make the Target Website more secure, and not to harm anyone else.",
        "If a finding concerns a vulnerability in a product or service of a third party, such as a software package or a plug-in, the Customer first reports it to that third party in confidence and gives it a reasonable time to fix it before making anything about it public.",
        "The Customer does not present the Report as a certificate, a quality mark or a guarantee by Nerd, and does not alter the Report in a way that distorts its content.",
      ],
    },
    {
      title: "Testing for a client",
      clauses: [
        "An agency, a developer or an administrator may order a Test for the website of a client, if the client has given a written authorisation for it or places the proof of control itself.",
        "The Customer remains the contracting party towards Nerd and is responsible for the Test. The Customer makes sure the client knows the Testing authorisation and agrees to it.",
        "The Customer does not offer the Service under its own name without Nerd's permission In Writing.",
      ],
    },
    {
      title: "Care for the Account",
      clauses: [
        "The Customer keeps access to the Account and to the Account's email address secure and does not share sign-in links and codes with unauthorised persons.",
        "The Customer provides correct details and uses no false name or false company details.",
      ],
    },
    {
      title: "Cooperating and reporting",
      clauses: [
        "The Customer cooperates when Nerd investigates a report from a third party, and on request provides the proof that the Customer was entitled.",
        "If the Customer notices that its Account has been misused, or that a Test touches something that should not fall under it, the Customer stops the Test and reports this to Nerd at once.",
      ],
    },
    {
      title: "What Nerd does in case of a breach",
      clauses: [
        {
          text: "In case of a breach of these rules, or a well-founded suspicion of one, Nerd may without prior warning:",
          items: [
            "stop running and waiting Tests;",
            "block the Account or a domain;",
            "withdraw a delivered Report;",
            "terminate the Agreement;",
            "inform the rightful holder of the tested system and competent authorities, sharing the details of the Account and the Test.",
          ],
        },
        "The Customer is liable for the damage Nerd and third parties suffer through the breach. Article 17 of the General terms and conditions applies.",
      ],
    },
  ],
};
