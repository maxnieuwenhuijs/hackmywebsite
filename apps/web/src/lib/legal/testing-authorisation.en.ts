import type { LegalText } from "./types";

// The English text of testing-authorisation.nl.ts, article by article. Change one and change the other.
export const testingAuthorisationEn: LegalText = {
  title: "Testing authorisation and rules of engagement",
  summary:
    "The permission you give us with every test to attack your website, and the rules our agents keep to: what falls within the test, what they do and what they never do.",
  preamble: [
    "Whoever breaks into a website without permission commits a criminal offence. This testing authorisation is that permission. The Customer gives it with every order of a Test, by accepting the statement shown when ordering. It is part of the Agreement.",
    "Capitalised terms have the meaning the General terms and conditions give them.",
  ],
  articles: [
    {
      title: "The authorisation",
      clauses: [
        "By ordering a Test the Customer gives Nerd permission to test the security of the Target Website with Agents, within the Package the Customer chooses and within the limits of this document.",
        {
          text: "The permission covers, in so far as the Package allows it:",
          items: [
            "approaching and mapping the Target Website, including parts that are not meant for the public;",
            "trying to circumvent, mislead or break security measures, such as sign-in, access control and input validation;",
            "using a vulnerability that has been found, in so far as needed to show that it exists and what its consequences are;",
            "viewing and recording data, in so far as needed as evidence of a finding;",
            "creating, changing and removing own test objects, only in a Package in which that is allowed and only with the explicit additional consent the Customer gives for it when ordering.",
          ],
        },
        "The permission applies to Nerd, to its directors and staff, to the Agents and to the third parties Nerd engages for the Test.",
        "The permission applies from the order until the Test has been finished, including the verification of findings.",
        "Acts that fall within this permission are not unlawful towards the Customer. The Customer does not hold Nerd and the persons of clause 3 liable for them and does not report them to the police.",
      ],
    },
    {
      title: "Who gives the authorisation",
      clauses: [
        "The Customer declares that it is the owner or rightful holder of the Target Website, or that it has been authorised by the owner or rightful holder to give this permission.",
        "Whoever orders the Test for an organisation declares that he or she is authorised to represent that organisation.",
        "If the Customer orders a Test of someone else's website, for example as an agency for a client, the Customer holds a written authorisation from that other party. The Customer gives Nerd that authorisation on first request.",
        "The Customer declares that it has the permission of third parties whose systems are involved in the Target Website, such as the hosting provider, the cloud supplier and the content delivery network, in so far as their terms require that permission for a security test.",
        "Nerd may ask for additional proof and may refuse a Test as long as that proof is missing.",
      ],
    },
    {
      title: "What the authorisation covers",
      clauses: [
        "The permission covers the Target Website: the exact domain name of which control has been established in the Portal and its www form, with all pages, functions, interfaces and files that can be reached at that address.",
        "Other subdomains, other domain names and other systems are not covered. The Customer adds those separately and orders a Test of their own for them.",
        "Nerd instructs the Agents to stay within the Target Website. A website often loads parts from other addresses and passes requests on to systems behind it. The Agents may fetch such parts as a visitor's browser does and may record what they see in doing so. A request to the Target Website may be passed on by the Target Website itself to another system. The Customer's permission also covers those connected systems, in so far as they serve the Target Website.",
        "If the domain name points to a different system during the Test than when ordering, that remains for the Customer's account.",
      ],
    },
    {
      title: "What the Agents do",
      clauses: [
        "Quick scan: the Agents map the pages, routes and interfaces of the Target Website and run light checks of access control and input handling. They send read-only requests only. Nothing is exploited and nothing on the Target Website is changed.",
        "Pentest: the Agents actively test the access control, input handling, sessions, interfaces and business logic of the Target Website. Among other things they try to gain access to what should be shielded, to enter commands or code where data is expected, and to forge sessions and tokens. They send no requests that are meant to change stored data.",
        "Deep: as the Pentest. In addition the Agents may demonstrate the consequences of a vulnerability on test objects they create themselves. They change only those own test objects and revert the changes. This happens only with the Customer's explicit additional consent when ordering.",
        {
          text: "In every Package the Agents may, within the limits of that Package, among other things:",
          items: [
            "use automated tools that detect known vulnerabilities;",
            "send requests with altered, forged or unexpected content;",
            "look for files, backups, settings and administration pages that should not be public;",
            "test the sign-in with a limited number of attempts, without deliberately locking accounts;",
            "check the settings of the domain name and of email.",
          ],
        },
        "What a Package includes exactly is stated on the site at the moment of ordering. That description takes precedence over this article.",
      ],
    },
    {
      title: "What the Agents do not do",
      clauses: [
        {
          text: "Nerd instructs the Agents never to do the following:",
          items: [
            "make the Target Website unreachable or overload it: no denial of service and no volume tests;",
            "change or delete existing data of the Customer or of its users;",
            "retrieve more data than is needed to demonstrate a finding, or use data for anything other than the Test;",
            "mislead people, such as with phishing or other forms of social engineering;",
            "attack visitors or users of the Target Website or leave malicious code behind for them;",
            "leave lasting access, back doors or other malicious software behind;",
            "attack systems that fall outside the Target Website.",
          ],
        },
        "These instructions describe how Nerd sets up the Test. They are not a guarantee. Article 7 of the General terms and conditions continues to apply.",
      ],
    },
    {
      title: "Recognisable test traffic",
      clauses: [
        "The test traffic comes from the scanner addresses Nerd publishes on the page for reporting abuse, and can be recognised by the name of the scanner in every request.",
        "The Customer may let those addresses through its defences, so that the Test can see more. If the Customer's defences stop the test traffic, the Test may find less. That is not a failure on Nerd's part.",
        "For every Test Nerd keeps a log of the requests the scanner made. It holds no content of requests, no cookies and no authorisation headers.",
      ],
    },
    {
      title: "Preparation by the Customer",
      clauses: [
        {
          text: "Before ordering a Test, the Customer arranges:",
          items: [
            "a recent and tested backup of the Target Website and the data on it;",
            "informing its administrators, its security team and its hosting provider, so that the test traffic is not mistaken for a real attack;",
            "a moment at which a disruption of the Target Website is acceptable;",
            "someone who can be reached during the Test and can stop the Test.",
          ],
        },
        "If the Target Website has parts that are particularly fragile or where a mistake has major consequences, the Customer tells Nerd beforehand or has a test environment tested.",
      ],
    },
    {
      title: "Stopping",
      clauses: [
        "The Customer can withdraw the permission for a Test at any moment by stopping the Test in the Portal. The Agents then stop as quickly as is reasonably possible, as a rule within about ten minutes.",
        "The withdrawal has no retroactive effect: what was done until that moment remains covered by the permission.",
        "Nerd may always stop a Test, as the General terms and conditions describe.",
        "In an emergency the Customer reaches Nerd through the email address and the telephone number on the page for reporting abuse.",
      ],
    },
    {
      title: "What may be left behind after the Test",
      clauses: [
        "Test objects the Agents create in a Deep test can be recognised by their name. The Report names every change and whether it was reverted. The Customer removes what has been left behind.",
        "The traces of the Test remain in the Customer's log files and monitoring systems.",
        "Nerd uses sign-in details, keys and tokens that were found only to show that they work, and only on the Target Website. The Customer replaces them after the Test.",
      ],
    },
    {
      title: "Special finds",
      clauses: [
        "The Data processing agreement applies to personal data the Agents come across during the Test.",
        "If Nerd sees signs during a Test that others have already broken into the Target Website, Nerd reports that in the Report or earlier. Nerd is not required to look for this and does not monitor the Target Website.",
        "If the law requires Nerd to report a find to a competent authority, Nerd does so.",
      ],
    },
    {
      title: "Record",
      clauses: [
        "For every Test Nerd records: the statement the Customer accepted, with the version and a checksum of the text, the moment, the Account, the IP address and the browser of the request, and the proof of control over the Target Website.",
        "Nerd keeps this record as the Privacy statement describes, also after the Account has been deleted, and may use and share it as article 12 of the General terms and conditions describes.",
        "Nerd's record provides full proof of the permission given, unless the Customer proves otherwise.",
      ],
    },
    {
      title: "Liability and indemnity",
      clauses: [
        "The risks of a Test are set out in article 7 of the General terms and conditions. Nerd's liability is limited as article 16 of the General terms and conditions provides.",
        "The Customer indemnifies Nerd as article 17 of the General terms and conditions provides, in particular for the case that the Customer was not entitled to give this permission or a required permission of a third party was missing.",
      ],
    },
  ],
};
